"""
The mat's binary frame: 0xAA 0x55 followed by the taxels, as uint8.

  102 bytes = header + 100 seat taxels                    (seat-only firmware)
  118 bytes = header + 100 seat taxels + 16 backrest taxels (dual-mat firmware)

Used as-is in MQTT messages, and as a continuous byte stream on the direct
Wi-Fi link. On a stream, taxel bytes can themselves contain 0xAA 0x55, so a
sync is only trusted once two headers line up exactly one frame apart; that
also tells which of the two frame sizes the board is sending. After that each
frame is checked in place and accepted the moment it is complete.
"""

SYNC = b"\xAA\x55"
FRAME_BYTES = 100                 # seat taxels
BACK_BYTES = 16                   # backrest taxels (dual firmware only)
FRAME_LEN = FRAME_BYTES + 2
DUAL_FRAME_LEN = FRAME_BYTES + BACK_BYTES + 2
_LENGTHS = (DUAL_FRAME_LEN, FRAME_LEN)


class FrameParser:
    def __init__(self):
        self.buf = bytearray()
        self.synced = False
        self.frame_len = FRAME_LEN

    def feed(self, chunk: bytes) -> list[bytes]:
        """Add bytes from the stream; return the payloads now complete
        (100 bytes from seat-only boards, 116 from dual-mat boards)."""
        self.buf += chunk
        frames = []
        while True:
            if self.synced:
                n = self.frame_len
                if len(self.buf) < n:
                    break
                if self.buf[:2] == SYNC:
                    frames.append(bytes(self.buf[2:n]))
                    del self.buf[:n]
                    continue
                self.synced = False
            i = self.buf.find(SYNC)
            if i < 0:
                del self.buf[:-1]       # keep a trailing 0xAA that may start a header
                break
            del self.buf[:i]
            if len(self.buf) < max(_LENGTHS) + 2:
                break
            for n in _LENGTHS:
                if self.buf[n:n + 2] == SYNC:
                    self.synced, self.frame_len = True, n
                    break
            else:
                del self.buf[:1]        # false header inside the data
        if len(self.buf) > 4 * DUAL_FRAME_LEN:
            del self.buf[:-DUAL_FRAME_LEN]
        return frames
