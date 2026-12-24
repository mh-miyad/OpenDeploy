fn main() {
    // cargo does not notice files that are added to a folder that a macro embeds.
    println!("cargo:rerun-if-changed=migrations");
    println!("cargo:rerun-if-changed=web/dist");
    println!("cargo:rerun-if-changed=web/src");
    println!("cargo:rerun-if-changed=web/index.html");
    let dist = std::path::Path::new("web/dist");
    if !dist.join("index.html").exists() {
        let _ = std::fs::create_dir_all(dist);
        let _ = std::fs::write(
            dist.join("index.html"),
            "<!doctype html><title>OpenDeploy</title><p>Web UI not built. Run npm run build in web/.</p>",
        );
    }
}
