#!/usr/bin/env python3
"""Unit tests for firmware/keydous/patch.py."""

import tempfile
import unittest
from pathlib import Path

import patch


def make_synthetic_stock() -> bytes:
    buf = bytearray(b"\xff" * patch.FLASH_SIZE)
    buf[patch.APP_HEADER_OFF : patch.APP_HEADER_OFF + len(patch.APP_HEADER_MAGIC)] = (
        patch.APP_HEADER_MAGIC
    )
    for h in patch.HUNKS:
        buf[h.offset : h.offset + len(h.stock)] = h.stock
    return bytes(buf)


class PatchTests(unittest.TestCase):
    def test_patch_and_revert_roundtrip(self) -> None:
        stock = make_synthetic_stock()
        self.assertEqual(patch.classify(stock), "stock")

        patched = patch.apply_patch(stock)
        self.assertEqual(patch.classify(patched), "patched")

        changed_pages = {i & ~0x7FF for i, (a, b) in enumerate(zip(stock, patched)) if a != b}
        self.assertEqual(changed_pages, {0x0F000, 0x0F800, 0x11800})
        self.assertEqual(sum(a != b for a, b in zip(stock, patched)), 80)

        reverted = patch.apply_patch(patched, revert=True)
        self.assertEqual(reverted, stock)

    def test_refuses_double_patch_or_wrong_bytes(self) -> None:
        stock = make_synthetic_stock()
        patched = patch.apply_patch(stock)
        with self.assertRaises(ValueError):
            patch.apply_patch(patched)

        corrupt = bytearray(stock)
        corrupt[0x0F64C] ^= 0xFF
        with self.assertRaises(ValueError):
            patch.apply_patch(bytes(corrupt))

        bad_hdr = bytearray(stock)
        bad_hdr[patch.APP_HEADER_OFF] = ord("X")
        with self.assertRaises(ValueError):
            patch.classify(bytes(bad_hdr))

        with self.assertRaises(ValueError):
            patch.classify(stock[:1024])

    def test_page_slices_cover_all_changes(self) -> None:
        stock = make_synthetic_stock()
        patched = patch.apply_patch(stock)
        with tempfile.TemporaryDirectory() as td:
            files = patch.write_pages(patched, Path(td))
            self.assertEqual([f.name for f in files], ["page_0f000_4k.bin", "page_11800_2k.bin"])
            rebuilt = bytearray(stock)
            for (_, start, end), f in zip(patch.PAGE_SLICES, files):
                chunk = f.read_bytes()
                self.assertEqual(len(chunk), end - start)
                rebuilt[start:end] = chunk
            self.assertEqual(bytes(rebuilt), patched)


if __name__ == "__main__":
    unittest.main()
