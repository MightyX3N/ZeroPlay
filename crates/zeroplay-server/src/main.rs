//! ZeroPlay server (the Docker image runs this).

#[tokio::main]
async fn main() {
    let result = async {
        let config = zeroplay_server::Config::from_env()?;
        zeroplay_server::serve(config, async {
            let _ = tokio::signal::ctrl_c().await;
        })
        .await
    }
    .await;
    if let Err(e) = result {
        eprintln!("error: {e:#}");
        std::process::exit(1);
    }
}
