//! Makes H.264 decoders show every picture as soon as it is decoded.
//!
//! A decoder may hold pictures back before showing them, to put them in display order. The
//! stream says how many it needs in its sequence parameter set (SPS): `max_num_reorder_frames`
//! and `max_dec_frame_buffering`, in the VUI's bitstream restriction. When the SPS doesn't say,
//! decoders must assume the worst case for the stream's level, and Android's hardware decoders
//! (used by the ZeroPlay app and by Chrome on Android alike) then hold back several pictures:
//! the picture lags behind. Desktop and Apple decoders show pictures at once anyway.
//!
//! Game streams never reorder pictures (no B-frames), so every SPS that passes through ZeroPlay
//! is rewritten to say so: no reordering, and a picture buffer no bigger than the stream's own
//! reference frames. Moonlight does the same for the same reason.

use bytes::{Bytes, BytesMut};

/// Rewrites the SPS in one H.264 RTP payload (a single NAL unit or a STAP-A aggregate).
/// Anything else, including an SPS that can't be read, is returned unchanged.
pub fn fix_rtp_payload(payload: &Bytes) -> Option<Bytes> {
    let first = *payload.first()?;
    match first & 0x1f {
        7 => fix_nal(payload).map(Bytes::from),
        24 => {
            // STAP-A: header, then (16-bit size, NAL unit) pairs.
            let mut out = BytesMut::with_capacity(payload.len() + 16);
            out.extend_from_slice(&payload[..1]);
            let mut rest = &payload[1..];
            let mut changed = false;
            while rest.len() >= 2 {
                let size = u16::from_be_bytes([rest[0], rest[1]]) as usize;
                if rest.len() < 2 + size {
                    return None;
                }
                let nal = &rest[2..2 + size];
                let fixed = if nal.first().map(|b| b & 0x1f) == Some(7) { fix_nal(nal) } else { None };
                let unit = fixed.as_deref().unwrap_or(nal);
                changed |= fixed.is_some();
                out.extend_from_slice(&(unit.len() as u16).to_be_bytes());
                out.extend_from_slice(unit);
                rest = &rest[2 + size..];
            }
            changed.then(|| out.freeze())
        }
        _ => None,
    }
}

/// Rewrites one SPS NAL unit (with its one-byte header, without a start code). `None` when it
/// already says "no reordering" or can't be read.
pub fn fix_nal(nal: &[u8]) -> Option<Vec<u8>> {
    let (&header, body) = nal.split_first()?;
    if header & 0x1f != 7 {
        return None;
    }
    let rbsp = unescape(body);
    let fixed = rewrite(&rbsp)?;
    let mut out = Vec::with_capacity(nal.len() + 8);
    out.push(header);
    out.extend_from_slice(&escape(&fixed));
    Some(out)
}

const HIGH_PROFILES: [u32; 12] = [100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134];

fn rewrite(rbsp: &[u8]) -> Option<Vec<u8>> {
    let mut r = Reader::new(rbsp);
    let mut w = Writer::default();
    // Everything up to the VUI is copied bit for bit, read only to find where the VUI starts.
    let profile = r.copy(&mut w, 8)?;
    r.copy(&mut w, 16)?; // constraint flags, level
    r.copy_ue(&mut w)?; // seq_parameter_set_id
    if HIGH_PROFILES.contains(&profile) {
        let chroma = r.copy_ue(&mut w)?;
        if chroma == 3 {
            r.copy(&mut w, 1)?;
        }
        r.copy_ue(&mut w)?;
        r.copy_ue(&mut w)?;
        r.copy(&mut w, 1)?;
        if r.copy(&mut w, 1)? == 1 {
            for i in 0..if chroma == 3 { 12 } else { 8 } {
                if r.copy(&mut w, 1)? == 1 {
                    let size = if i < 6 { 16 } else { 64 };
                    let (mut last, mut next) = (8i64, 8i64);
                    for _ in 0..size {
                        if next != 0 {
                            let delta = r.copy_se(&mut w)?;
                            next = (last + delta + 256) % 256;
                        }
                        last = if next == 0 { last } else { next };
                    }
                }
            }
        }
    }
    r.copy_ue(&mut w)?; // log2_max_frame_num
    match r.copy_ue(&mut w)? {
        0 => {
            r.copy_ue(&mut w)?;
        }
        1 => {
            r.copy(&mut w, 1)?;
            r.copy_se(&mut w)?;
            r.copy_se(&mut w)?;
            for _ in 0..r.copy_ue(&mut w)? {
                r.copy_se(&mut w)?;
            }
        }
        _ => {}
    }
    let refs = r.copy_ue(&mut w)?; // max_num_ref_frames
    r.copy(&mut w, 1)?;
    r.copy_ue(&mut w)?;
    r.copy_ue(&mut w)?;
    if r.copy(&mut w, 1)? == 0 {
        r.copy(&mut w, 1)?;
    }
    r.copy(&mut w, 1)?;
    if r.copy(&mut w, 1)? == 1 {
        for _ in 0..4 {
            r.copy_ue(&mut w)?;
        }
    }
    let buffering = refs.max(1);
    if r.read(1)? == 0 {
        // No VUI: add one that says only this.
        w.put(1, 1);
        for _ in 0..8 {
            w.put(0, 1); // aspect, overscan, signal type, chroma loc, timing, nal hrd, vcl hrd, pic struct
        }
        put_restriction(&mut w, None, buffering);
    } else {
        w.put(1, 1);
        if r.copy(&mut w, 1)? == 1 && r.copy(&mut w, 8)? == 255 {
            r.copy(&mut w, 32)?;
        }
        if r.copy(&mut w, 1)? == 1 {
            r.copy(&mut w, 1)?;
        }
        if r.copy(&mut w, 1)? == 1 {
            r.copy(&mut w, 4)?;
            if r.copy(&mut w, 1)? == 1 {
                r.copy(&mut w, 24)?;
            }
        }
        if r.copy(&mut w, 1)? == 1 {
            r.copy_ue(&mut w)?;
            r.copy_ue(&mut w)?;
        }
        if r.copy(&mut w, 1)? == 1 {
            r.copy(&mut w, 32)?;
            r.copy(&mut w, 32)?;
            r.copy(&mut w, 1)?;
        }
        let nal_hrd = r.copy(&mut w, 1)? == 1;
        if nal_hrd {
            copy_hrd(&mut r, &mut w)?;
        }
        let vcl_hrd = r.copy(&mut w, 1)? == 1;
        if vcl_hrd {
            copy_hrd(&mut r, &mut w)?;
        }
        if nal_hrd || vcl_hrd {
            r.copy(&mut w, 1)?;
        }
        r.copy(&mut w, 1)?; // pic_struct_present
        let existing = if r.read(1)? == 1 {
            let keep = [r.read(1)?, r.ue()?, r.ue()?, r.ue()?, r.ue()?];
            let reorder = r.ue()?;
            let dec = r.ue()?;
            if reorder == 0 && dec <= buffering {
                return None; // already right
            }
            Some(keep)
        } else {
            None
        };
        put_restriction(&mut w, existing, buffering);
    }
    // rbsp_trailing_bits
    w.put(1, 1);
    while w.bits % 8 != 0 {
        w.put(0, 1);
    }
    Some(w.bytes)
}

/// bitstream_restriction_flag = 1, the given (or the standard's default) motion vector limits,
/// max_num_reorder_frames = 0 and max_dec_frame_buffering = the reference frames.
fn put_restriction(w: &mut Writer, keep: Option<[u32; 5]>, buffering: u32) {
    let [mv_over, bytes_denom, bits_denom, mv_h, mv_v] = keep.unwrap_or([1, 2, 1, 16, 16]);
    w.put(1, 1);
    w.put(mv_over, 1);
    w.ue(bytes_denom);
    w.ue(bits_denom);
    w.ue(mv_h);
    w.ue(mv_v);
    w.ue(0);
    w.ue(buffering);
}

fn copy_hrd(r: &mut Reader, w: &mut Writer) -> Option<()> {
    let count = r.copy_ue(w)?;
    r.copy(w, 8)?;
    for _ in 0..=count {
        r.copy_ue(w)?;
        r.copy_ue(w)?;
        r.copy(w, 1)?;
    }
    r.copy(w, 20)?;
    Some(())
}

/// Removes emulation prevention bytes (00 00 03 → 00 00).
fn unescape(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len());
    let mut zeros = 0;
    for &b in data {
        if zeros >= 2 && b == 3 {
            zeros = 0;
            continue;
        }
        zeros = if b == 0 { zeros + 1 } else { 0 };
        out.push(b);
    }
    out
}

/// Adds emulation prevention bytes back.
fn escape(data: &[u8]) -> Vec<u8> {
    let mut out = Vec::with_capacity(data.len() + 4);
    let mut zeros = 0;
    for &b in data {
        if zeros >= 2 && b <= 3 {
            out.push(3);
            zeros = 0;
        }
        zeros = if b == 0 { zeros + 1 } else { 0 };
        out.push(b);
    }
    out
}

struct Reader<'a> {
    data: &'a [u8],
    bit: usize,
}

impl<'a> Reader<'a> {
    fn new(data: &'a [u8]) -> Self {
        Reader { data, bit: 0 }
    }
    fn read(&mut self, n: u32) -> Option<u32> {
        let mut v = 0u32;
        for _ in 0..n {
            let byte = *self.data.get(self.bit / 8)?;
            v = (v << 1) | ((byte >> (7 - self.bit % 8)) & 1) as u32;
            self.bit += 1;
        }
        Some(v)
    }
    fn ue(&mut self) -> Option<u32> {
        let mut zeros = 0;
        while self.read(1)? == 0 {
            zeros += 1;
            if zeros > 31 {
                return None;
            }
        }
        Some((1u32 << zeros) - 1 + self.read(zeros)?)
    }
    fn copy(&mut self, w: &mut Writer, n: u32) -> Option<u32> {
        let v = self.read(n)?;
        w.put(v, n);
        Some(v)
    }
    fn copy_ue(&mut self, w: &mut Writer) -> Option<u32> {
        let v = self.ue()?;
        w.ue(v);
        Some(v)
    }
    fn copy_se(&mut self, w: &mut Writer) -> Option<i64> {
        let k = self.copy_ue(w)? as i64;
        Some(if k % 2 == 1 { (k + 1) / 2 } else { -(k / 2) })
    }
}

#[derive(Default)]
struct Writer {
    bytes: Vec<u8>,
    bits: usize,
}

impl Writer {
    fn put(&mut self, v: u32, n: u32) {
        for i in (0..n).rev() {
            if self.bits % 8 == 0 {
                self.bytes.push(0);
            }
            if (v >> i) & 1 == 1 {
                *self.bytes.last_mut().unwrap() |= 1 << (7 - self.bits % 8);
            }
            self.bits += 1;
        }
    }
    fn ue(&mut self, v: u32) {
        let x = v as u64 + 1;
        let len = 64 - x.leading_zeros();
        for _ in 0..len - 1 {
            self.put(0, 1);
        }
        for i in (0..len).rev() {
            self.put(((x >> i) & 1) as u32, 1);
        }
    }
}

/// What an SPS says about reordering: (max_num_reorder_frames, max_dec_frame_buffering), or
/// None when it doesn't say. For tests and logging.
pub fn reorder_info(nal: &[u8]) -> Option<(u32, u32)> {
    let rbsp = unescape(nal.get(1..)?);
    // Rewriting and reading back would hide the original; parse with a throwaway writer.
    let mut r = Reader::new(&rbsp);
    let mut w = Writer::default();
    let profile = r.copy(&mut w, 8)?;
    r.copy(&mut w, 16)?;
    r.copy_ue(&mut w)?;
    if HIGH_PROFILES.contains(&profile) {
        let chroma = r.copy_ue(&mut w)?;
        if chroma == 3 {
            r.copy(&mut w, 1)?;
        }
        r.copy_ue(&mut w)?;
        r.copy_ue(&mut w)?;
        r.copy(&mut w, 1)?;
        if r.copy(&mut w, 1)? == 1 {
            return None; // scaling lists: not needed for the tests
        }
    }
    r.copy_ue(&mut w)?;
    match r.copy_ue(&mut w)? {
        0 => {
            r.copy_ue(&mut w)?;
        }
        1 => return None,
        _ => {}
    }
    r.copy_ue(&mut w)?;
    r.copy(&mut w, 1)?;
    r.copy_ue(&mut w)?;
    r.copy_ue(&mut w)?;
    if r.copy(&mut w, 1)? == 0 {
        r.copy(&mut w, 1)?;
    }
    r.copy(&mut w, 1)?;
    if r.copy(&mut w, 1)? == 1 {
        for _ in 0..4 {
            r.copy_ue(&mut w)?;
        }
    }
    if r.read(1)? == 0 {
        return None;
    }
    if r.read(1)? == 1 && r.read(8)? == 255 {
        r.read(32)?;
    }
    if r.read(1)? == 1 {
        r.read(1)?;
    }
    if r.read(1)? == 1 {
        r.read(4)?;
        if r.read(1)? == 1 {
            r.read(24)?;
        }
    }
    if r.read(1)? == 1 {
        r.ue()?;
        r.ue()?;
    }
    if r.read(1)? == 1 {
        r.read(32)?;
        r.read(32)?;
        r.read(1)?;
    }
    let nal_hrd = r.read(1)? == 1;
    if nal_hrd {
        copy_hrd(&mut r, &mut w)?;
    }
    let vcl_hrd = r.read(1)? == 1;
    if vcl_hrd {
        copy_hrd(&mut r, &mut w)?;
    }
    if nal_hrd || vcl_hrd {
        r.read(1)?;
    }
    r.read(1)?;
    if r.read(1)? == 0 {
        return None;
    }
    r.read(1)?;
    for _ in 0..4 {
        r.ue()?;
    }
    Some((r.ue()?, r.ue()?))
}

#[cfg(test)]
mod tests {
    use super::*;

    fn hex(s: &str) -> Vec<u8> {
        (0..s.len()).step_by(2).map(|i| u8::from_str_radix(&s[i..i + 2], 16).unwrap()).collect()
    }

    /// A real OpenH264 SPS (1280x720) with its VUI taken out: it says nothing about reordering.
    const NO_VUI: &str = "6742c0208c8d402802dc80";
    const PPS: &str = "68ce3c80";

    #[test]
    fn adds_no_reordering_to_an_sps_without_vui() {
        assert_eq!(reorder_info(&hex(NO_VUI)), None);
        let fixed = fix_nal(&hex(NO_VUI)).unwrap();
        assert_eq!(reorder_info(&fixed), Some((0, 1)));
        // Already right: left alone.
        assert_eq!(fix_nal(&fixed), None);
    }

    #[test]
    fn fixes_the_sps_inside_a_stap_a_packet() {
        let (sps, pps) = (hex(NO_VUI), hex(PPS));
        let mut payload = vec![24u8];
        for nal in [&sps, &pps] {
            payload.extend_from_slice(&(nal.len() as u16).to_be_bytes());
            payload.extend_from_slice(nal);
        }
        let out = fix_rtp_payload(&Bytes::from(payload)).unwrap();
        assert_eq!(out[0], 24);
        let size = u16::from_be_bytes([out[1], out[2]]) as usize;
        assert_eq!(reorder_info(&out[3..3 + size]), Some((0, 1)));
        // The PPS after it is unchanged.
        let rest = &out[3 + size..];
        let pps_size = u16::from_be_bytes([rest[0], rest[1]]) as usize;
        assert_eq!(&rest[2..2 + pps_size], &pps[..]);
    }

    #[test]
    fn leaves_other_packets_alone() {
        assert_eq!(fix_rtp_payload(&Bytes::from_static(&[0x65, 0x88, 0x84])), None); // IDR slice
        assert_eq!(fix_rtp_payload(&Bytes::from_static(&[0x7c, 0x85, 0x88])), None); // FU-A
    }
}
