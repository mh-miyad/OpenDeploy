CREATE TABLE opendeploy.server_connect (
    id text PRIMARY KEY,
    secret_hash bytea NOT NULL,
    ssh_key_id text NOT NULL REFERENCES "ssh-key" ("sshKeyId") ON DELETE CASCADE,
    organization_id text NOT NULL REFERENCES organization (id) ON DELETE CASCADE,
    user_id text NOT NULL REFERENCES "user" (id) ON DELETE CASCADE,
    server_type text NOT NULL,
    cleanup boolean NOT NULL,
    expires_at timestamptz NOT NULL,
    used_at timestamptz
);
