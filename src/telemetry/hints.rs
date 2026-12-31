//! What the form of a log provider shows beside its fields.

use serde_json::{Value, json};

pub fn docs(kind: &str) -> &'static str {
    match kind {
        "loki" => "https://grafana.com/docs/loki/latest/",
        "prometheus_remote_write" => {
            "https://vector.dev/docs/reference/configuration/sinks/prometheus_remote_write/"
        }
        "elasticsearch" => "https://vector.dev/docs/reference/configuration/sinks/elasticsearch/",
        "datadog" => "https://docs.datadoghq.com/logs/",
        "betterstack" => "https://betterstack.com/docs/logs/vector/",
        "splunk_hec" => "https://vector.dev/docs/reference/configuration/sinks/splunk_hec_logs/",
        "aws_cloudwatch" => {
            "https://docs.aws.amazon.com/AmazonCloudWatch/latest/logs/WhatIsCloudWatchLogs.html"
        }
        "new_relic" => {
            "https://docs.newrelic.com/docs/data-apis/ingest-apis/metric-api/introduction-metric-api/"
        }
        "influxdb" => "https://vector.dev/docs/reference/configuration/sinks/influxdb_metrics/",
        _ => "",
    }
}

/// Adds the example value and the explanation of one field.
pub fn add(kind: &str, field: &mut Value) {
    let (placeholder, help) = match (kind, field["key"].as_str().unwrap_or("")) {
        ("loki", "endpoint") => (
            "https://loki.example.com",
            "Base address of Loki. It takes logs only.",
        ),
        ("loki", "username") => ("", "Empty if Loki asks for no sign-in."),
        ("prometheus_remote_write", "endpoint") => (
            "http://prometheus.example.com:9090/api/v1/write",
            "The remote write address. Prometheus needs --web.enable-remote-write-receiver.",
        ),
        ("elasticsearch", "endpoint") => ("https://elasticsearch.example.com:9200", ""),
        ("elasticsearch", "username") => ("", "Empty to sign in with an API key."),
        ("datadog", "site") => ("datadoghq.com", "datadoghq.com (US1) or datadoghq.eu (EU)."),
        ("betterstack", "endpoint") => (
            "in.logs.betterstack.com",
            "Shown next to the source token, without https://.",
        ),
        ("splunk_hec", "endpoint") => (
            "https://splunk.example.com:8088",
            "Base address including the port of the HTTP Event Collector.",
        ),
        ("aws_cloudwatch", "region") => ("us-east-1", ""),
        ("aws_cloudwatch", "logGroup") => ("/dokploy/logs", "Created on first use."),
        ("new_relic", "apiKey") => ("", "An INGEST - LICENSE key."),
        ("new_relic", "accountId") => ("1234567", ""),
        ("new_relic", "region") => ("us", "us or eu."),
        ("influxdb", "endpoint") => ("http://influxdb.example.com:8086", ""),
        ("influxdb", "bucket") => ("", "Bucket in version 2, database in version 3."),
        _ => return,
    };
    if !placeholder.is_empty() {
        field["placeholder"] = json!(placeholder);
    }
    if !help.is_empty() {
        field["helpText"] = json!(help);
    }
}
