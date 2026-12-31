//! What a failure of Docker, Git, SSH or a build probably means, and what to do about it.

const CAUSES: &[(&[&str], &str)] = &[
    (
        &["no space left on device", "disk quota exceeded"],
        "The disk of the server is full. Remove images, volumes and files that nobody needs, or add a larger disk.",
    ),
    (
        &[
            "port is already allocated",
            "address already in use",
            "is already in use by service",
        ],
        "Something else already uses this port. Choose another port, or stop what uses it.",
    ),
    (
        &["toomanyrequests", "pull rate limit"],
        "Docker Hub allows no more downloads from this server for now. Wait a few hours, or add a Docker Hub account under Registry.",
    ),
    (
        &[
            "pull access denied",
            "requested access to the resource is denied",
        ],
        "The image does not exist, or it is private. Check its name, or add an account for its registry under Registry.",
    ),
    (
        &[
            "incorrect username or password",
            "unauthorized: authentication required",
        ],
        "The user name or the password is wrong. Many registries want an access token instead of the password.",
    ),
    (
        &["manifest unknown", "failed to resolve reference"],
        "The image has no such version. Check the part of its name after the colon.",
    ),
    (
        &["no matching manifest for"],
        "The image does not exist for the processor of this server. Choose another version of it.",
    ),
    (
        &[
            "cannot connect to the docker daemon",
            "is the docker daemon running",
        ],
        "Docker does not run on this server. Start it there with: systemctl start docker",
    ),
    (
        &["this node is not a swarm manager"],
        "Docker Swarm is not set up on this server. Run the setup of the server again.",
    ),
    (
        &["no suitable node"],
        "No server of the cluster can run this. Check the placement rules, and whether a server has enough free memory and CPU.",
    ),
    (
        &[
            "signal: killed",
            "exit code: 137",
            "exit code 137",
            "out of memory",
            "cannot allocate memory",
        ],
        "The server ran out of memory. Build one thing at a time, add swap, or use a larger server.",
    ),
    (
        &["permission denied (publickey"],
        "The SSH key was refused. Add its public key on the other side, or choose another key.",
    ),
    (
        &[
            "host key verification failed",
            "remote host identification has changed",
        ],
        "The other side shows another identity than before. Make sure it is still the same server, then connect it again.",
    ),
    (
        &[
            "could not read username for",
            "authentication failed for",
            "repository not found",
            "invalid username or password",
        ],
        "The repository does not exist, or this account may not read it. Check its address and the Git account.",
    ),
    (
        &["couldn't find remote ref", "not found in upstream origin"],
        "The repository has no such branch. Check the name of the branch.",
    ),
    (
        &[
            "failed to read dockerfile",
            "unable to evaluate symlinks in dockerfile path",
        ],
        "There is no Dockerfile at this path. Check the path in the build settings.",
    ),
    (
        &["missing script:"],
        "The package.json of the app has no such script. Add it, or change the build command.",
    ),
    (
        &["yaml: line", "yaml: unmarshal errors"],
        "The Compose file is not written correctly. Check the indentation near the line that is named.",
    ),
    (
        &[
            "could not resolve host",
            "no such host",
            "temporary failure in name resolution",
            "failed to lookup address",
            "name or service not known",
        ],
        "The address was not found. Check its spelling and the DNS settings of the server.",
    ),
    (
        &["no such service", "no such container", "no such task"],
        "This does not run any more. Deploy it again, then open this page again.",
    ),
    (
        &["connection refused"],
        "Nothing answers at this address and port. Check that the other side runs and that the port is right.",
    ),
    (
        &[
            "connection timed out",
            "i/o timeout",
            "operation timed out",
            "no route to host",
        ],
        "The other side did not answer in time. Check its address and whether a firewall blocks the port.",
    ),
    (
        &["connection reset by peer"],
        "The other side closed the connection. It may be restarting, or it blocks this server. Try again in a minute.",
    ),
];

/// Logs also hold warnings that were survived, so what was written last counts.
pub fn cause(text: &str) -> Option<&'static str> {
    let text = text.to_ascii_lowercase();
    CAUSES
        .iter()
        .rev()
        .filter_map(|(signs, meaning)| {
            let at = signs.iter().filter_map(|s| text.rfind(s)).max()?;
            Some((at, *meaning))
        })
        .max_by_key(|(at, _)| *at)
        .map(|(_, meaning)| meaning)
}

/// Like `cause`, for the end of a long log.
pub fn cause_in_log(log: &str) -> Option<&'static str> {
    const LINES: usize = 40;
    let start = log
        .trim_end()
        .rmatch_indices('\n')
        .nth(LINES - 1)
        .map_or(0, |(at, _)| at);
    cause(&log[start..])
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_last_failure_counts() {
        let log =
            "curl: (7) Connection refused, trying again\nwrite /app/x: no space left on device\n";
        assert!(cause(log).unwrap().contains("disk"));
        assert!(cause("Step 3/9 : RUN npm ci").is_none());
        for (signs, meaning) in CAUSES {
            for sign in *signs {
                assert_eq!(*sign, sign.to_ascii_lowercase());
                assert_eq!(cause(sign), Some(*meaning), "{sign}");
            }
        }
    }

    #[test]
    fn only_the_end_of_a_log_counts() {
        let log = format!(
            "no space left on device\n{}failed ä\n",
            "building\n".repeat(60)
        );
        assert_eq!(cause_in_log(&log), None);
        assert!(cause_in_log("no space left on device").is_some());
        assert!(cause_in_log("").is_none());
    }
}
