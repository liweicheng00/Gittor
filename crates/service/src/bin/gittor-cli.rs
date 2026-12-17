//! The command line of Gittor without the app, for development and tests. The app binary runs the same
//! commands: `gittor review ...`.

fn main() {
    gittor_service::cli::run_if_requested();
    let _ = gittor_service::cli::run(&["--help".to_string()], &mut std::io::stdout(), &mut std::io::empty());
    std::process::exit(2);
}
