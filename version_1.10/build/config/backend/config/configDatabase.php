<?php
// PRODUCTION database credentials.
//
// This file is the release copy: build.bat overlays it onto
// release_<stamp>/backend/config/configDatabase.php, so the local development
// credentials in version_1.07/backend/config/ are never shipped.
//
// Every value can still be overridden by an environment variable on the host.

define('DB_HOST', getenv('DB_HOST') ?: 'db.example.com');
define('DB_USERNAME', getenv('DB_USERNAME') ?: 'db_user');
define('DB_PASSWORD', getenv('DB_PASSWORD') ?: 'DB_PASSWORD_REMOVED');
define('DB_DATABASE', getenv('DB_DATABASE') ?: 'db_user_portfolio');
