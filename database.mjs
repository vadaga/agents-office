import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';

const sqlString = value => `'${String(value ?? '').replaceAll("'", "''")}'`;

function text(value) {
  return typeof value === 'string' ? value.trim().slice(0, 2000) : '';
}

export function normalizeProfile(input) {
  if (!input || typeof input !== 'object') throw new Error('Profile payload is required');
  const organization = text(input.organization);
  if (!organization) throw new Error('Organization name is required');
  const users = Math.max(1, Math.min(1000000, Number(input.users) || 1));
  const integrations = Array.isArray(input.integrations) ? [...new Set(input.integrations.map(text).filter(Boolean))].slice(0, 30) : [];
  const departments = Array.isArray(input.departments) ? [...new Set(input.departments.map(text).filter(Boolean))].slice(0, 20) : [];
  const approval = ['review', 'controlled', 'auto'].includes(input.approval) ? input.approval : 'review';
  const model = ['sonnet', 'opus', 'fable'].includes(input.model) ? input.model : 'sonnet';
  return {
    organization,
    industry: text(input.industry).slice(0, 200),
    stage: text(input.stage).slice(0, 100),
    users,
    goals: text(input.goals).slice(0, 5000),
    cloud: text(input.cloud).slice(0, 100),
    region: text(input.region).slice(0, 100),
    environment: text(input.environment).slice(0, 100),
    database: text(input.database || input.database_name).slice(0, 100),
    databaseProvider: text(input.databaseProvider || input.database_provider).slice(0, 100),
    architecture: text(input.architecture).slice(0, 100),
    integrations,
    departments,
    approval,
    model
  };
}

export function openDatabase(rootDir, dataDirOverride = null) {
  const dataDir = dataDirOverride || path.join(rootDir, 'data');
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, 'agents-office.sqlite');
  const db = {
    path: dbPath,
    exec(sql) {
      const r = spawnSync('sqlite3', [dbPath], { input: sql, encoding: 'utf8', timeout: 10000 });
      if (r.error) throw r.error;
      if (r.status !== 0) throw new Error((r.stderr || 'SQLite command failed').trim());
      return r.stdout;
    },
    query(sql) {
      const r = spawnSync('sqlite3', ['-json', dbPath], { input: sql, encoding: 'utf8', timeout: 10000 });
      if (r.error) throw r.error;
      if (r.status !== 0) throw new Error((r.stderr || 'SQLite query failed').trim());
      const out = r.stdout.trim();
      return out ? JSON.parse(out) : [];
    },
    close() {}
  };

  db.exec(`
    PRAGMA foreign_keys = ON;
    PRAGMA journal_mode = WAL;
    CREATE TABLE IF NOT EXISTS workspace_profile (
      id INTEGER PRIMARY KEY CHECK (id = 1),
      organization TEXT NOT NULL CHECK (length(trim(organization)) > 0),
      industry TEXT NOT NULL DEFAULT '', stage TEXT NOT NULL DEFAULT '', users INTEGER NOT NULL DEFAULT 1 CHECK (users >= 1),
      goals TEXT NOT NULL DEFAULT '', cloud TEXT NOT NULL DEFAULT '', region TEXT NOT NULL DEFAULT '', environment TEXT NOT NULL DEFAULT '',
      database_name TEXT NOT NULL DEFAULT '', database_provider TEXT NOT NULL DEFAULT '', architecture TEXT NOT NULL DEFAULT '',
      approval TEXT NOT NULL DEFAULT 'review', model TEXT NOT NULL DEFAULT 'sonnet', created_at TEXT NOT NULL, updated_at TEXT NOT NULL
    );
    CREATE TABLE IF NOT EXISTS workspace_integrations (
      profile_id INTEGER NOT NULL DEFAULT 1 CHECK (profile_id = 1), name TEXT NOT NULL,
      PRIMARY KEY (profile_id, name), FOREIGN KEY (profile_id) REFERENCES workspace_profile(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS workspace_departments (
      profile_id INTEGER NOT NULL DEFAULT 1 CHECK (profile_id = 1), department TEXT NOT NULL,
      PRIMARY KEY (profile_id, department), FOREIGN KEY (profile_id) REFERENCES workspace_profile(id) ON DELETE CASCADE
    );
    CREATE TABLE IF NOT EXISTS workspace_audit (
      id INTEGER PRIMARY KEY AUTOINCREMENT, action TEXT NOT NULL, snapshot TEXT NOT NULL, created_at TEXT NOT NULL
    );
  `);

  if (!getProfile(db)) {
    let legacy = null;
    try { legacy = JSON.parse(fs.readFileSync(path.join(dataDir, 'workspace-profile.json'), 'utf8')); } catch {}
    if (legacy?.organization) saveProfile(db, legacy);
  }
  return db;
}

export function saveProfile(db, input) {
  const p = normalizeProfile(input);
  const now = new Date().toISOString();
  const existing = db.query('SELECT created_at FROM workspace_profile WHERE id = 1')[0];
  db.exec(`
    BEGIN;
    INSERT INTO workspace_profile (
      id, organization, industry, stage, users, goals, cloud, region, environment,
      database_name, database_provider, architecture, approval, model, created_at, updated_at
    ) VALUES (1, ${sqlString(p.organization)}, ${sqlString(p.industry)}, ${sqlString(p.stage)}, ${p.users}, ${sqlString(p.goals)},
      ${sqlString(p.cloud)}, ${sqlString(p.region)}, ${sqlString(p.environment)}, ${sqlString(p.database)}, ${sqlString(p.databaseProvider)},
      ${sqlString(p.architecture)}, ${sqlString(p.approval)}, ${sqlString(p.model)}, ${sqlString(existing?.created_at || now)}, ${sqlString(now)})
    ON CONFLICT(id) DO UPDATE SET
      organization=excluded.organization, industry=excluded.industry, stage=excluded.stage, users=excluded.users,
      goals=excluded.goals, cloud=excluded.cloud, region=excluded.region, environment=excluded.environment,
      database_name=excluded.database_name, database_provider=excluded.database_provider, architecture=excluded.architecture,
      approval=excluded.approval, model=excluded.model, updated_at=excluded.updated_at;
    DELETE FROM workspace_integrations WHERE profile_id = 1;
    DELETE FROM workspace_departments WHERE profile_id = 1;
    ${p.integrations.map(name => `INSERT INTO workspace_integrations (profile_id, name) VALUES (1, ${sqlString(name)});`).join('\n')}
    ${p.departments.map(department => `INSERT INTO workspace_departments (profile_id, department) VALUES (1, ${sqlString(department)});`).join('\n')}
    INSERT INTO workspace_audit (action, snapshot, created_at) VALUES (${sqlString(existing ? 'workspace.updated' : 'workspace.created')}, ${sqlString(JSON.stringify(p))}, ${sqlString(now)});
    COMMIT;
  `);
  const profile = getProfile(db);
  const jsonPath = path.join(path.dirname(db.path), 'workspace-profile.json');
  fs.writeFileSync(jsonPath, JSON.stringify(profile, null, 2));
  return profile;
}

export function getProfile(db) {
  const rows = db.query(`SELECT organization, industry, stage, users, goals, cloud, region, environment,
    database_name, database_provider, architecture, approval, model, created_at, updated_at
    FROM workspace_profile WHERE id = 1`);
  if (!rows.length) return null;
  const row = rows[0];
  const integrations = db.query('SELECT name FROM workspace_integrations WHERE profile_id = 1 ORDER BY name').map(x => x.name);
  const departments = db.query('SELECT department FROM workspace_departments WHERE profile_id = 1 ORDER BY department').map(x => x.department);
  return {
    organization: row.organization, industry: row.industry, stage: row.stage, users: row.users, goals: row.goals,
    cloud: row.cloud, region: row.region, environment: row.environment, database: row.database_name,
    databaseProvider: row.database_provider, architecture: row.architecture, integrations, departments,
    approval: row.approval, model: row.model, createdAt: row.created_at, updatedAt: row.updated_at
  };
}

export function deleteProfile(db) {
  db.exec(`DELETE FROM workspace_departments WHERE profile_id = 1;
    DELETE FROM workspace_integrations WHERE profile_id = 1;
    DELETE FROM workspace_profile WHERE id = 1;
    INSERT INTO workspace_audit (action, snapshot, created_at) VALUES ('workspace.reset', '{}', ${sqlString(new Date().toISOString())});`);
  const jsonPath = path.join(path.dirname(db.path), 'workspace-profile.json');
  try { fs.unlinkSync(jsonPath); } catch {}
  return null;
}

export function profileAudit(db, limit = 20) {
  const rows = db.query(`SELECT id, action, snapshot, created_at FROM workspace_audit ORDER BY id DESC LIMIT ${Math.max(1, Math.min(100, limit))}`);
  return rows.map(row => ({ id: row.id, action: row.action, snapshot: JSON.parse(row.snapshot), createdAt: row.created_at }));
}
