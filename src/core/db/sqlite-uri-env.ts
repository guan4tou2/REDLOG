// Spec 073 FR-032: SQLite reads `file:` URI filenames only when better-sqlite3's
// addon finds SQLITE_USE_URI=1 in the environment as it loads, once per process
// (better-sqlite3 src/addon.cpp, ConfigureURI); its build leaves URIs off. The
// archived read-only open needs a URI for `immutable=1` (sqlite-uri.ts).
//
// So this module is the first import of every entry that can load
// better-sqlite3: the main process (src/main/index.ts), each worker, and
// src/core/db/index.ts. It imports nothing, so it runs before any module that
// does. test/sqlite-uri-entries.test.ts fails when an entry imports something
// else first.
//
// The main thread is the one that counts. A worker thread's process.env is its
// own copy, which getenv() in the addon does not see; the main thread's
// assignment reaches the process environment, and the addon is configured once
// for every thread. The workers import it all the same, so the order holds for
// any entry that is someday run as its own process.
//
// With URIs on, SQLite parses a filename as a URI only when it starts with
// `file:`. Every other open in RedLog passes ':memory:' or an absolute path.
process.env.SQLITE_USE_URI = '1'

export {}
