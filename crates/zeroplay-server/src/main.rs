//! ZeroPlay server, as its own program (the Docker image runs this).

use zeroplay_server::Config;

#[tokio::main]
async fn main() {
    let result = async {
        let config = Config::from_env()?;
        zeroplay_server::serve(
            config,
            |_| {},
            async {
                let _ = tokio::signal::ctrl_c().await;
            },
        )
        .await
    }
    .await;
    if let Err(error) = result {
        let error: anyhow::Error = error;
        eprintln!("error: {error:#}");
        std::process::exit(1);
    }
}
