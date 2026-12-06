#include <windows.h>
#include <d3d11.h>
#include <dwmapi.h>
#include <wincodec.h>
#include <windows.graphics.capture.interop.h>
#include <windows.graphics.directx.direct3d11.interop.h>
#include <winrt/Windows.Foundation.Metadata.h>
#include <winrt/Windows.Graphics.Capture.h>
#include <fcntl.h>
#include <io.h>
#include <algorithm>
#include <cmath>
#include <cstdio>
#include <memory>
#include <stdexcept>
#include <vector>

using namespace winrt;
using namespace winrt::Windows::Graphics;
using namespace winrt::Windows::Graphics::Capture;
using namespace winrt::Windows::Graphics::DirectX;
using namespace winrt::Windows::Graphics::DirectX::Direct3D11;

static void RequireWindow(HWND window, DWORD process) {
    DWORD actual = 0;
    GetWindowThreadProcessId(window, &actual);
    if (!process || actual != process || !IsWindowVisible(window) || IsIconic(window))
        throw std::runtime_error("Target window changed, closed or is minimized.");
    DWORD mode = 0;
    if (GetWindowDisplayAffinity(window, &mode) && mode != WDA_NONE)
        throw std::runtime_error("The target window disallows screen capture.");
}

static RECT FrameBounds(HWND window, SizeInt32 size) {
    RECT frame{};
    auto fits = [&] { return frame.right - frame.left == size.Width && frame.bottom - frame.top == size.Height; };
    if (SUCCEEDED(DwmGetWindowAttribute(window, DWMWA_EXTENDED_FRAME_BOUNDS, &frame, sizeof(frame))) && fits())
        return frame;
    if (GetWindowRect(window, &frame) && fits()) return frame;
    throw std::runtime_error("Window geometry changed or the captured bounds cannot be matched.");
}

static std::vector<BYTE> EncodeJpeg(ID3D11Texture2D* frame, SizeInt32 size, UINT width, UINT height) {
    com_ptr<ID3D11Device> device;
    frame->GetDevice(device.put());
    com_ptr<ID3D11DeviceContext> context;
    device->GetImmediateContext(context.put());
    D3D11_TEXTURE2D_DESC source{};
    frame->GetDesc(&source);
    if (source.Width < static_cast<UINT>(size.Width) || source.Height < static_cast<UINT>(size.Height))
        throw std::runtime_error("Window was resized during capture.");

    D3D11_TEXTURE2D_DESC copy = source;
    copy.Width = size.Width;
    copy.Height = size.Height;
    copy.Usage = D3D11_USAGE_STAGING;
    copy.BindFlags = 0;
    copy.CPUAccessFlags = D3D11_CPU_ACCESS_READ;
    copy.MiscFlags = 0;
    com_ptr<ID3D11Texture2D> staging;
    check_hresult(device->CreateTexture2D(&copy, nullptr, staging.put()));
    D3D11_BOX region{0, 0, 0, copy.Width, copy.Height, 1};
    context->CopySubresourceRegion(staging.get(), 0, 0, 0, 0, frame, 0, &region);

    auto factory = create_instance<IWICImagingFactory>(CLSID_WICImagingFactory);
    com_ptr<IWICBitmap> bitmap;
    D3D11_MAPPED_SUBRESOURCE pixels{};
    check_hresult(context->Map(staging.get(), 0, D3D11_MAP_READ, 0, &pixels));
    auto bitmapResult = factory->CreateBitmapFromMemory(copy.Width, copy.Height, GUID_WICPixelFormat32bppBGRA,
        pixels.RowPitch, pixels.RowPitch * copy.Height, static_cast<BYTE*>(pixels.pData), bitmap.put());
    context->Unmap(staging.get(), 0);
    check_hresult(bitmapResult);

    com_ptr<IWICBitmapScaler> scaled;
    check_hresult(factory->CreateBitmapScaler(scaled.put()));
    check_hresult(scaled->Initialize(bitmap.get(), width, height, WICBitmapInterpolationModeFant));
    com_ptr<IWICFormatConverter> converted;
    check_hresult(factory->CreateFormatConverter(converted.put()));
    check_hresult(converted->Initialize(scaled.get(), GUID_WICPixelFormat24bppBGR,
        WICBitmapDitherTypeNone, nullptr, 0.0, WICBitmapPaletteTypeCustom));

    com_ptr<IStream> stream;
    check_hresult(CreateStreamOnHGlobal(nullptr, TRUE, stream.put()));
    com_ptr<IWICBitmapEncoder> encoder;
    check_hresult(factory->CreateEncoder(GUID_ContainerFormatJpeg, nullptr, encoder.put()));
    check_hresult(encoder->Initialize(stream.get(), WICBitmapEncoderNoCache));
    com_ptr<IWICBitmapFrameEncode> encoded;
    check_hresult(encoder->CreateNewFrame(encoded.put(), nullptr));
    check_hresult(encoded->Initialize(nullptr));
    check_hresult(encoded->WriteSource(converted.get(), nullptr));
    check_hresult(encoded->Commit());
    check_hresult(encoder->Commit());

    STATSTG info{};
    check_hresult(stream->Stat(&info, STATFLAG_NONAME));
    if (info.cbSize.QuadPart == 0 || info.cbSize.QuadPart > 1900000)
        throw std::runtime_error("Window screenshot exceeded the size limit.");
    std::vector<BYTE> jpeg(static_cast<size_t>(info.cbSize.QuadPart));
    check_hresult(stream->Seek({}, STREAM_SEEK_SET, nullptr));
    ULONG read = 0;
    check_hresult(stream->Read(jpeg.data(), static_cast<ULONG>(jpeg.size()), &read));
    if (read != jpeg.size()) throw std::runtime_error("Window screenshot was incomplete.");
    return jpeg;
}

static void CaptureWindow(HWND window, DWORD process) {
    init_apartment();
    SetThreadDpiAwarenessContext(DPI_AWARENESS_CONTEXT_PER_MONITOR_AWARE_V2);
    RequireWindow(window, process);
    if (!GraphicsCaptureSession::IsSupported()) throw std::runtime_error("Windows Graphics Capture is unavailable.");

    GraphicsCaptureItem item{nullptr};
    auto interop = get_activation_factory<GraphicsCaptureItem, IGraphicsCaptureItemInterop>();
    check_hresult(interop->CreateForWindow(window, guid_of<GraphicsCaptureItem>(), put_abi(item)));
    const auto size = item.Size();
    if (size.Width <= 0 || size.Height <= 0 || size.Width > 16384 || size.Height > 16384 ||
        static_cast<int64_t>(size.Width) * size.Height > 40000000)
        throw std::runtime_error("Target window size is outside capture limits.");
    const auto bounds = FrameBounds(window, size);

    com_ptr<ID3D11Device> device;
    auto result = D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_HARDWARE, nullptr, D3D11_CREATE_DEVICE_BGRA_SUPPORT,
        nullptr, 0, D3D11_SDK_VERSION, device.put(), nullptr, nullptr);
    if (FAILED(result)) {
        check_hresult(D3D11CreateDevice(nullptr, D3D_DRIVER_TYPE_WARP, nullptr, D3D11_CREATE_DEVICE_BGRA_SUPPORT,
            nullptr, 0, D3D11_SDK_VERSION, device.put(), nullptr, nullptr));
    }
    com_ptr<::IInspectable> inspectable;
    check_hresult(CreateDirect3D11DeviceFromDXGIDevice(device.as<IDXGIDevice>().get(), inspectable.put()));
    auto pool = Direct3D11CaptureFramePool::CreateFreeThreaded(inspectable.as<IDirect3DDevice>(),
        DirectXPixelFormat::B8G8R8A8UIntNormalized, 1, size);
    auto arrival = std::make_shared<handle>(CreateEventW(nullptr, FALSE, FALSE, nullptr));
    if (!*arrival) throw_last_error();
    auto registration = pool.FrameArrived(auto_revoke, [arrival](auto const&, auto const&) { SetEvent(arrival->get()); });
    auto session = pool.CreateCaptureSession(item);
    if (winrt::Windows::Foundation::Metadata::ApiInformation::IsPropertyPresent(
        L"Windows.Graphics.Capture.GraphicsCaptureSession", L"IsCursorCaptureEnabled"))
        session.IsCursorCaptureEnabled(false);
    session.StartCapture();
    if (WaitForSingleObject(arrival->get(), 4000) != WAIT_OBJECT_0)
        throw std::runtime_error("No image arrived from the target window.");
    auto frame = pool.TryGetNextFrame();
    if (!frame || frame.ContentSize().Width != size.Width || frame.ContentSize().Height != size.Height)
        throw std::runtime_error("Target window changed during capture.");
    auto access = frame.Surface().as<::Windows::Graphics::DirectX::Direct3D11::IDirect3DDxgiInterfaceAccess>();
    com_ptr<ID3D11Texture2D> texture;
    check_hresult(access->GetInterface(__uuidof(ID3D11Texture2D), texture.put_void()));
    const auto scale = (std::min)({1.0, 1600.0 / size.Width, 1000.0 / size.Height});
    const auto width = (std::max)(1u, static_cast<UINT>(std::floor(size.Width * scale)));
    const auto height = (std::max)(1u, static_cast<UINT>(std::floor(size.Height * scale)));
    auto jpeg = EncodeJpeg(texture.get(), size, width, height);
    frame.Close();
    session.Close();
    registration.revoke();
    pool.Close();
    RequireWindow(window, process);
    const auto current = FrameBounds(window, size);
    if (!EqualRect(&bounds, &current)) throw std::runtime_error("Target window moved during capture.");
    _setmode(_fileno(stdout), _O_BINARY);
    printf("%ld %ld %d %d %u %u\n", bounds.left, bounds.top, size.Width, size.Height, width, height);
    if (fwrite(jpeg.data(), 1, jpeg.size(), stdout) != jpeg.size() || fflush(stdout) != 0)
        throw std::runtime_error("Could not return the window screenshot.");
}

int wmain(int argc, wchar_t** argv) {
    if (argc != 3) return 2;
    try {
        CaptureWindow(reinterpret_cast<HWND>(_wcstoui64(argv[1], nullptr, 10)), wcstoul(argv[2], nullptr, 10));
        return 0;
    } catch (const hresult_error& error) {
        fprintf(stderr, "%s\n", to_string(error.message()).c_str());
    } catch (const std::exception& error) {
        fprintf(stderr, "%s\n", error.what());
    }
    return 1;
}
