<?php
// Database credentials. Set the matching environment variables in production to
// override the values baked in here.

// // Local development
define('DB_HOST', 'localhost');
define('DB_USERNAME', 'root');
define('DB_PASSWORD', 'root');
// Same name as production, so a production export imports as it is. Holds the
// generated test data; a migrated copy of production is db_user_portfolio_live
// (start the PHP server with DB_DATABASE set to that name to use it).
define('DB_DATABASE', getenv('DB_DATABASE') ?: 'db_user_portfolio');

// define('DB_HOST', getenv('DB_HOST') ?: 'db.example.com');
// define('DB_USERNAME', getenv('DB_USERNAME') ?: 'db_user');
// define('DB_PASSWORD', getenv('DB_PASSWORD') ?: 'DB_PASSWORD_REMOVED');
// define('DB_DATABASE', getenv('DB_DATABASE') ?: 'db_user_portfolio');
