package database

import (
	"database/sql"
	"os"
	"testing"
)

func TestOutsideViewMigration(t *testing.T) {
	for _, driver := range []string{"sqlite", "pgx"} {
		t.Run(driver, func(t *testing.T) {
			dsn := ":memory:"
			if driver == "pgx" {
				dsn = os.Getenv("RAVEN_TEST_DATABASE_URL")
				if dsn == "" {
					t.Skip("RAVEN_TEST_DATABASE_URL is required for PostgreSQL")
				}
			}
			db, err := sql.Open(driver, dsn)
			if err != nil {
				t.Fatal(err)
			}
			defer db.Close()
			db.SetMaxOpenConns(1)
			for _, statement := range []string{
				`CREATE TEMP TABLE schema_migrations (version TEXT PRIMARY KEY, checksum TEXT, applied_at TEXT)`,
				`CREATE TEMP TABLE nests (id TEXT PRIMARY KEY)`,
				`INSERT INTO nests VALUES ('existing')`,
			} {
				if _, err := db.Exec(statement); err != nil {
					t.Fatal(err)
				}
			}
			migration := updateMigration{version: "2026122401_outside_view", statements: outsideViewStatements()}
			for range 2 {
				if err := applyUpdateMigration(db, driver, migration); err != nil {
					t.Fatal(err)
				}
			}
			if _, err := db.Exec(`INSERT INTO nests (id) VALUES ('new')`); err != nil {
				t.Fatal(err)
			}
			for _, room := range []string{"existing", "new"} {
				var flags int
				var pending sql.NullInt64
				if err := db.QueryRow(rebind(driver, `SELECT outside_view, outside_pending FROM nests WHERE id = ?`), room).Scan(&flags, &pending); err != nil {
					t.Fatal(err)
				}
				if flags != 1 || pending.Valid {
					t.Fatalf("%s defaults: flags=%d pending=%+v", room, flags, pending)
				}
			}
			if _, err := db.Exec(`UPDATE nests SET outside_view = 32`); err == nil {
				t.Fatal("invalid settings were accepted")
			}
		})
	}
}
