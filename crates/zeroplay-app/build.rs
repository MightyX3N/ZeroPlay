//! Gives the Windows program its icon and name (shown in Explorer and the taskbar).

fn main() {
    #[cfg(windows)]
    {
        let mut res = winresource::WindowsResource::new();
        res.set_icon("assets/zeroplay.ico");
        res.set("ProductName", "ZeroPlay");
        res.set("FileDescription", "ZeroPlay");
        if let Err(error) = res.compile() {
            println!("cargo:warning=no program icon: {error}");
        }
    }
}
