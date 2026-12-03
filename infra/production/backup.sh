#!/bin/bash
# The whole database into one file, now and then every BACKUP_EVERY_SECONDS (a day).
# A dump is written under another name and renamed when it is whole: a file called
# positive-....sql.gz is always a complete backup. The newest fourteen are kept here; with
# S3_BUCKET set each is also copied to s3://<bucket>/positive/backups/.
# Bringing one back (on the server, with the backend stopped):
#   docker compose stop backend web
#   docker compose exec -T backup sh -c 'gunzip -c /backups/<file> | psql "$DATABASE_URL"'
#   docker compose start backend web
# (a dump made here drops and makes again every table it holds: --clean --if-exists)
set -o pipefail
while true; do
  name="positive-$(date -u +%Y%m%d-%H%M%S).sql.gz"
  if pg_dump --clean --if-exists --no-owner "$DATABASE_URL" | gzip > "/backups/$name.part" && mv "/backups/$name.part" "/backups/$name"; then
    echo "BACKUP_OK $name $(stat -c %s "/backups/$name") bytes"
    if [ -n "$S3_BUCKET" ]; then
      aws s3 cp --only-show-errors "/backups/$name" "s3://$S3_BUCKET/positive/backups/$name" && echo "BACKUP_COPIED s3://$S3_BUCKET/positive/backups/$name" || echo "BACKUP_COPY_FAILED $name"
    fi
    ls -1t /backups/positive-*.sql.gz | tail -n +15 | xargs -r rm --
  else
    rm -f "/backups/$name.part"
    echo "BACKUP_FAILED $name"
  fi
  sleep "${BACKUP_EVERY_SECONDS:-86400}"
done
