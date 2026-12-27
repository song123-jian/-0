using System;
using System.Collections.Generic;
using System.IO;
using System.IO.Pipes;
using System.Text;
using System.Text.RegularExpressions;
using System.Threading.Tasks;
using System.Web.Script.Serialization;

internal static class BrowserHandoffHost {
  private const int MaximumFrame = 256 * 1024;
  private const string Origin = "chrome-extension://paanplaabmlfakhjniobjikgagapcfeh/";

  private static byte[] ReadFrame(Stream stream) {
    var header = new byte[4];
    if (!ReadExact(stream, header, true)) return null;
    int length = BitConverter.ToInt32(header, 0);
    if (length <= 0 || length > MaximumFrame) throw new InvalidDataException();
    var data = new byte[length];
    ReadExact(stream, data, false);
    return data;
  }

  private static bool ReadExact(Stream stream, byte[] data, bool canEnd) {
    int read = 0;
    while (read < data.Length) {
      int count = stream.Read(data, read, data.Length - read);
      if (count == 0) {
        if (canEnd && read == 0) return false;
        throw new EndOfStreamException();
      }
      read += count;
    }
    return true;
  }

  private static void WriteFrame(Stream stream, byte[] data) {
    byte[] header = BitConverter.GetBytes(data.Length);
    stream.Write(header, 0, header.Length);
    stream.Write(data, 0, data.Length);
    stream.Flush();
  }

  private static void Pump(Stream from, Stream to) {
    byte[] packet;
    while ((packet = ReadFrame(from)) != null) WriteFrame(to, packet);
  }

  private static int Main(string[] args) {
    if (args.Length < 1 || args[0] != Origin) return 2;
    try {
      using (var input = Console.OpenStandardInput())
      using (var output = Console.OpenStandardOutput()) {
        byte[] first = ReadFrame(input);
        if (first == null || first.Length > 512) return 2;
        var request = new JavaScriptSerializer().Deserialize<Dictionary<string, object>>(new UTF8Encoding(false, true).GetString(first));
        object value;
        if (request == null || !request.TryGetValue("code", out value) || !(value is string)) return 2;
        string code = (string)value;
        if (!Regex.IsMatch(code, @"\A[a-f0-9]{32}\z", RegexOptions.CultureInvariant)) return 2;
        using (var pipe = new NamedPipeClientStream(".", "scodex-browser-handoff-" + code, PipeDirection.InOut, PipeOptions.Asynchronous)) {
          pipe.Connect(2000);
          WriteFrame(pipe, first);
          var outbound = Task.Factory.StartNew(() => Pump(input, pipe), TaskCreationOptions.LongRunning);
          var inbound = Task.Factory.StartNew(() => Pump(pipe, output), TaskCreationOptions.LongRunning);
          Task.WaitAny(outbound, inbound);
          return 0;
        }
      }
    } catch { return 3; }
  }
}
