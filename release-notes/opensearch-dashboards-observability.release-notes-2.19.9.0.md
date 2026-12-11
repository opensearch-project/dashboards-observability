## Version 2.19.9 Release Notes

Compatible with OpenSearch and OpenSearch Dashboards version 2.19.9

### Maintenance

* Bump cross-spawn to 7.1.2 to fix CVE-2026-137199 command injection vulnerability ([#3005](https://github.com/opensearch-project/dashboards-observability/pull/3005))
* Bump fast-uri to 3.1.8 to address CVE-2026-86472 ([#2997](https://github.com/opensearch-project/dashboards-observability/pull/2997))
* Replace react-graph-vis with a local VisGraph component to remove vulnerable plugin-level uuid dependency (CVE-2026-41907) ([#3006](https://github.com/opensearch-project/dashboards-observability/pull/3006))
