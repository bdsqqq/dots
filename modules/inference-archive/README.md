# retired wire archive

the full-body inference recorder, publisher, collector, ClickHouse index, and
scheduled archive backups are retired. a 657 KB native Pi session produced 55 MB
of repeated client/upstream wire journals; transport capture was the wrong
default for conversation retention.

existing data is retained, not deleted:

- htz-lab's producer, collector, and derived database state moved off its disk on
  2026-12-25, after a full read-back matched every file hash. it's snapshot
  `979126705e55` (tag `inference-archive-retired`) in the
  [StorageBox repository](../backup/ssd-01/drive.json). restic paths are
  `/inference-archive` and `/inference-archive-database`; restore them under
  `~/.local/share/`;
- any copies on other hosts, at the same `~/.local/share/` paths;
- earlier encrypted snapshots in the same repository.

do not treat retirement as permission to prune these files or snapshots. the
[broker](../cli-proxy-api/README.md) and opt-in one-hop peering remain independent.
Pi's native session JSONL remains its conversation record; request-metadata
entries in that file are future work, not a replacement implemented here.
