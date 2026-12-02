//! Rewrites every SPS in an Annex B H.264 file the way ZeroPlay's server does:
//! `cargo run --example fix_sps -- in.h264 out.h264`
fn main() {
    let args: Vec<String> = std::env::args().collect();
    let data = std::fs::read(&args[1]).expect("read");
    // Split at start codes.
    let mut starts = Vec::new();
    let mut i = 0;
    while i + 3 <= data.len() {
        if data[i] == 0 && data[i + 1] == 0 && data[i + 2] == 1 {
            starts.push(i + 3);
            i += 3;
        } else {
            i += 1;
        }
    }
    let mut out = Vec::new();
    let (mut seen, mut fixed) = (0, 0);
    for (n, &s) in starts.iter().enumerate() {
        let mut end = starts.get(n + 1).map(|e| e - 3).unwrap_or(data.len());
        while end > s && data[end - 1] == 0 {
            end -= 1;
        }
        let nal = &data[s..end];
        out.extend_from_slice(&[0, 0, 0, 1]);
        if nal.first().map(|b| b & 0x1f) == Some(7) {
            seen += 1;
            println!("before: {:?}", zeroplay_xbox::sps::reorder_info(nal));
            if let Some(f) = zeroplay_xbox::sps::fix_nal(nal) {
                fixed += 1;
                println!("after:  {:?}", zeroplay_xbox::sps::reorder_info(&f));
                out.extend_from_slice(&f);
                continue;
            }
        }
        out.extend_from_slice(nal);
    }
    std::fs::write(&args[2], out).expect("write");
    println!("SPS seen {seen}, rewritten {fixed}");
}
