"""Synthetic fixtures only; never open a user's contract in these tests."""

import hashlib
from io import BytesIO
import json
from pathlib import Path
import subprocess
import sys
import tempfile
import unittest

from pypdf import PdfReader, PdfWriter
from pypdf.generic import (
    ArrayObject, DecodedStreamObject, DictionaryObject, NameObject, NumberObject,
    TextStringObject,
)

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import contract_pdf


def make_fixture(path, *, watermark=True, nested=False, malformed=False,
                 unsafe=False, named_property=False, repeat=1, overlapping=False):
    writer = PdfWriter()
    page = writer.add_blank_page(400, 300)
    font = DictionaryObject({
        NameObject("/Type"): NameObject("/Font"),
        NameObject("/Subtype"): NameObject("/Type1"),
        NameObject("/BaseFont"): NameObject("/Helvetica"),
    })
    fonts = DictionaryObject({NameObject("/F1"): writer._add_object(font)})
    trial = DecodedStreamObject()
    trial.update({
        NameObject("/Type"): NameObject("/XObject"),
        NameObject("/Subtype"): NameObject("/Form"),
        NameObject("/BBox"): ArrayObject([NumberObject(v) for v in [0, 0, 300, 60]]),
        NameObject("/Resources"): DictionaryObject({NameObject("/Font"): fonts}),
    })
    trial.set_data(b"BT /F1 54 Tf .75 g 1 0 0 1 0 5 Tm (TRIAL) Tj ET")
    stamp = DecodedStreamObject()
    stamp.update({
        NameObject("/Type"): NameObject("/XObject"),
        NameObject("/Subtype"): NameObject("/Image"),
        NameObject("/Width"): NumberObject(12),
        NameObject("/Height"): NumberObject(12),
        NameObject("/ColorSpace"): NameObject("/DeviceRGB"),
        NameObject("/BitsPerComponent"): NumberObject(8),
    })
    stamp.set_data(bytes(v for y in range(12) for x in range(12)
                         for v in ((210, 0, 0) if x in (0, 11) or y in (0, 11)
                                   or x == y else (255, 255, 255))))
    page[NameObject("/Resources")] = DictionaryObject({
        NameObject("/Font"): fonts,
        NameObject("/XObject"): DictionaryObject({
            NameObject("/Trial99"): writer._add_object(trial),
            NameObject("/StampImage"): writer._add_object(stamp),
        }),
    })
    body = (
        b"BT /F1 12 Tf 1 0 0 1 30 260 Tm (CONTRACT - SAMPLE) Tj ET\n"
        b"BT /F1 12 Tf 1 0 0 1 30 220 Tm (Unit price) Tj ET\n"
        b"BT /F1 12 Tf 1 0 0 1 260 220 Tm (18.41) Tj ET\n"
        b"q 56 0 0 56 310 30 cm /StampImage Do Q\n"
    )
    properties = DictionaryObject({
        NameObject("/Type"): NameObject("/Pagination"),
        NameObject("/Subtype"): NameObject("/Watermark"),
    })
    marker = b"/Artifact << /Type /Pagination /Subtype /Watermark >> BDC\n"
    if named_property:
        page["/Resources"][NameObject("/Properties")] = DictionaryObject({
            NameObject("/WMProps"): writer._add_object(properties),
        })
        marker = b"/Artifact /WMProps BDC\n"
    payload = b"q 1 0 0 1 65 125 cm /Trial99 Do Q\n"
    if nested:
        payload = b"/Span BMC\n" + payload + b"EMC\n"
    if unsafe:
        payload = b"1 0 0 1 65 125 cm /Trial99 Do\n"
    if watermark:
        if overlapping:
            payload = marker + payload + b"EMC\n"
        body += (marker + payload + (b"" if malformed else b"EMC\n")) * repeat
    content = DecodedStreamObject()
    content.set_data(body)
    page[NameObject("/Contents")] = writer._add_object(content)
    with Path(path).open("xb") as handle:
        writer.write(handle)


class ContractPdfTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="contract-pdf-test-")
        self.addCleanup(self.temp.cleanup)
        self.source = Path(self.temp.name) / "source.pdf"
        self.output = Path(self.temp.name) / "edited.pdf"
        make_fixture(self.source)
        self.original = self.source.read_bytes()
        self.digest = hashlib.sha256(self.original).hexdigest()

    def edit(self, **overrides):
        options = dict(source_sha256=self.digest, selected=["1:1"], expected_count=1)
        options.update(overrides)
        return contract_pdf.remove_watermarks(self.source, self.output, **options)

    def reset_fixture(self, **options):
        # Only the synthetic input owned by this test is replaced.
        self.source.unlink()
        make_fixture(self.source, **options)
        self.original = self.source.read_bytes()
        self.digest = hashlib.sha256(self.original).hexdigest()

    def assert_rejected(self, **options):
        with self.assertRaises(contract_pdf.PdfEditError):
            self.edit(**options)
        self.assertFalse(self.output.exists())
        self.assertEqual(self.source.read_bytes(), self.original)

    def test_inspection_binds_source_and_dynamic_candidate(self):
        report = contract_pdf.inspect_pdf(self.source)
        self.assertEqual(report["source_sha256"], self.digest)
        self.assertTrue(report["can_auto_remove"])
        self.assertEqual(report["pages"][0]["candidates"][0]["id"], "1:1")
        self.assertEqual(report["pages"][0]["candidates"][0]["objects"], ["/Trial99"])
        self.assertEqual(self.source.read_bytes(), self.original)

    def test_rejects_overlapping_watermark_blocks(self):
        self.reset_fixture(overlapping=True)
        self.assert_rejected()

    def test_rejects_encrypted_pdf_without_password_workflow(self):
        writer = PdfWriter(clone_from=PdfReader(BytesIO(self.original)))
        writer.encrypt("synthetic-fixture-only", algorithm="AES-256")
        with self.source.open("wb") as handle:
            writer.write(handle)
        self.original = self.source.read_bytes()
        self.digest = hashlib.sha256(self.original).hexdigest()
        report = contract_pdf.inspect_pdf(self.source)
        self.assertTrue(report["encrypted"])
        self.assertFalse(report["can_auto_remove"])
        self.assert_rejected()

    def test_rejects_form_and_signature_fields_but_not_stamp_image(self):
        for field_type in ("/Tx", "/Sig"):
            with self.subTest(field_type=field_type):
                writer = PdfWriter(clone_from=PdfReader(BytesIO(self.original)))
                field = DictionaryObject({NameObject("/FT"): NameObject(field_type),
                                          NameObject("/T"): TextStringObject("SyntheticField")})
                writer._root_object[NameObject("/AcroForm")] = DictionaryObject({
                    NameObject("/Fields"): ArrayObject([writer._add_object(field)]),
                })
                buffer = BytesIO()
                writer.write(buffer)
                data = buffer.getvalue()
                form_path = Path(self.temp.name) / (field_type[1:] + ".pdf")
                form_path.write_bytes(data)
                report = contract_pdf.inspect_pdf(form_path)
                self.assertFalse(report["can_auto_remove"])
                self.assertEqual(report["has_signature_indicator"], field_type == "/Sig")
                with self.assertRaises(contract_pdf.PdfEditError):
                    contract_pdf.remove_watermarks(
                        form_path, self.output, source_sha256=hashlib.sha256(data).hexdigest(),
                        selected=["1:1"], expected_count=1,
                    )
                self.assertFalse(self.output.exists())

    def test_rendered_difference_is_only_in_watermark_region(self):
        import pypdfium2 as pdfium
        from PIL import ImageChops, ImageDraw

        def render(path):
            document = pdfium.PdfDocument(str(path))
            page = document[0]
            bitmap = page.render(scale=2)
            try:
                return bitmap.to_pil().convert("RGB").copy()
            finally:
                bitmap.close()
                page.close()
                document.close()

        self.edit()
        before, after = render(self.source), render(self.output)
        difference = ImageChops.difference(before, after)
        bounds = difference.getbbox()
        self.assertIsNotNone(bounds)
        outside = difference.copy()
        ImageDraw.Draw(outside).rectangle((100, 200, 700, 380), fill=(0, 0, 0))
        self.assertIsNone(outside.getbbox(), bounds)
        self.assertEqual(before.crop((610, 420, 750, 550)).tobytes(),
                         after.crop((610, 420, 750, 550)).tobytes())
        self.assertEqual(before.crop((40, 50, 740, 190)).tobytes(),
                         after.crop((40, 50, 740, 190)).tobytes())

    def test_real_cli_competing_writes_create_only_one_valid_output(self):
        script = Path(contract_pdf.__file__)
        command = [sys.executable, "-X", "utf8", "-B", str(script), "remove-watermark",
                   str(self.source), str(self.output), "--source-sha256", self.digest,
                   "--select", "1:1", "--expected-count", "1"]
        first = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        second = subprocess.Popen(command, stdout=subprocess.PIPE, stderr=subprocess.PIPE)
        try:
            result1 = first.communicate(timeout=30)
            result2 = second.communicate(timeout=30)
        finally:
            for process in (first, second):
                if process.poll() is None:
                    process.kill()
                    process.communicate()
        self.assertEqual(sorted([first.returncode, second.returncode]), [0, 2])
        successful = result1 if first.returncode == 0 else result2
        report = json.loads(successful[0].decode("utf-8"))
        self.assertEqual(report["output_sha256"], hashlib.sha256(self.output.read_bytes()).hexdigest())
        self.assertNotIn("TRIAL", PdfReader(self.output).pages[0].extract_text())
        self.assertEqual(self.source.read_bytes(), self.original)

    def test_rejects_wrong_source_hash(self):
        self.assert_rejected(source_sha256="0" * 64)

    def test_rejects_wrong_count(self):
        self.assert_rejected(expected_count=2)

    def test_rejects_unknown_selection(self):
        self.assert_rejected(selected=["1:9"])

    def test_rejects_duplicate_selection(self):
        self.assert_rejected(selected=["1:1", "1:1"], expected_count=2)

    def test_rejects_no_watermark(self):
        self.reset_fixture(watermark=False)
        self.assert_rejected()

    def test_rejects_unbalanced_marked_content(self):
        self.reset_fixture(malformed=True)
        self.assert_rejected()

    def test_rejects_graphics_state_leak(self):
        self.reset_fixture(unsafe=True)
        self.assert_rejected()

    def test_preserves_unselected_watermark(self):
        self.reset_fixture(repeat=2)
        self.edit(selected=["1:2"])
        self.assertEqual(PdfReader(self.output).pages[0].extract_text().count("TRIAL"), 1)

    def test_accepts_balanced_nested_markers_and_named_properties(self):
        self.reset_fixture(nested=True, named_property=True)
        self.edit()
        self.assertNotIn("TRIAL", PdfReader(self.output).pages[0].extract_text())

    def test_does_not_overwrite_existing_output(self):
        self.output.write_bytes(b"existing user data")
        with self.assertRaises(contract_pdf.PdfEditError):
            self.edit()
        self.assertEqual(self.output.read_bytes(), b"existing user data")
        self.assertEqual(self.source.read_bytes(), self.original)

    def test_does_not_overwrite_source(self):
        with self.assertRaises(contract_pdf.PdfEditError):
            contract_pdf.remove_watermarks(
                self.source, self.source, source_sha256=self.digest,
                selected=["1:1"], expected_count=1,
            )
        self.assertEqual(self.source.read_bytes(), self.original)

    def test_removes_only_selected_watermark_and_preserves_body_and_stamp(self):
        contract_pdf.remove_watermarks(
            self.source, self.output, source_sha256=self.digest,
            selected=["1:1"], expected_count=1,
        )
        reader = PdfReader(self.output, strict=True)
        text = reader.pages[0].extract_text()
        self.assertNotIn("TRIAL", text)
        self.assertIn("CONTRACT - SAMPLE", text)
        self.assertIn("18.41", text)
        before_stamp = PdfReader(self.source).pages[0]["/Resources"]["/XObject"]["/StampImage"]
        after_stamp = reader.pages[0]["/Resources"]["/XObject"]["/StampImage"]
        self.assertEqual(before_stamp.get_data(), after_stamp.get_data())
        self.assertEqual(self.source.read_bytes(), self.original)


if __name__ == "__main__":
    unittest.main()
