\set ON_ERROR_STOP on
CREATE ROLE codesync_app NOLOGIN;
CREATE ROLE codesync_migration LOGIN;
CREATE ROLE codesync_runtime LOGIN;
GRANT codesync_app TO codesync_runtime;
\password codesync_migration
\password codesync_runtime
CREATE DATABASE codesync OWNER codesync_migration;
REVOKE CONNECT ON DATABASE codesync FROM PUBLIC;
GRANT CONNECT ON DATABASE codesync TO codesync_runtime;
