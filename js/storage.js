/**
 * Local-First IndexedDB Storage + Zero-Server GitHub Gist Private Cloud Sync
 * Works across macOS / Windows / Linux Tauri Desktop Apps and Modern Web Browsers.
 */
(function (global) {
  'use strict';

  const DB_NAME = 'ExamSprintQuizDB';
  const DB_VERSION = 1;
  const STORE_NAME = 'kv';
  const LS_PREFIX = 'examsprint_v1_';
  const GIST_FILENAME = 'examsprint_cloud_sync.json';

  let dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    // Once a fallback database exists, keep using it across launches.
    try {
      if (global.localStorage.getItem(FALLBACK_KEY) !== null) return Promise.resolve(null);
    } catch (_) { /* IndexedDB may still be available. */ }
    if (typeof indexedDB === 'undefined') {
      dbPromise = Promise.resolve(null);
      return dbPromise;
    }
    dbPromise = new Promise((resolve, reject) => {
      function openFailed(error) {
        // v3.0.1 also supported localStorage-only installations.
        try {
          if (legacyValue('banks') !== null) return resolve(null);
        } catch (fallbackError) {
          return reject(fallbackError);
        }
        reject(error || new Error('无法打开本地题库数据库'));
      }
      try {
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = (e) => {
          const db = e.target.result;
          if (!db.objectStoreNames.contains(STORE_NAME)) {
            db.createObjectStore(STORE_NAME);
          }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => openFailed(req.error);
      } catch (err) {
        openFailed(err);
      }
    });
    return dbPromise;
  }

  const baseline = new Map();
  const FALLBACK_KEY = LS_PREFIX + 'state_v302';
  let writeQueue = Promise.resolve();

  function equal(a, b) {
    return JSON.stringify(a) === JSON.stringify(b);
  }

  function legacyValue(key) {
    // An old installation may only have a localStorage copy for this key.
    try {
      const raw = global.localStorage.getItem(LS_PREFIX + key);
      return raw === null ? null : JSON.parse(raw);
    } catch (err) {
      if (err.name === 'SecurityError') return null;
      throw err;
    }
  }

  function fallbackState() {
    return JSON.parse(global.localStorage.getItem(FALLBACK_KEY) || '{}');
  }

  function readKeys(db, keys) {
    if (!db) {
      const saved = fallbackState();
      return keys.map(k => Object.hasOwn(saved, k) ? saved[k] : legacyValue(k));
    }
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE_NAME, 'readonly');
      const requests = keys.map(k => tx.objectStore(STORE_NAME).get(k));
      tx.onabort = () => reject(tx.error || new Error('读取本地数据失败'));
      tx.oncomplete = () => {
        try { resolve(requests.map((r, i) => r.result === undefined ? legacyValue(keys[i]) : r.result)); }
        catch (err) { reject(err); }
      };
    });
  }

  function mergeEntry(before, wanted, current) {
    if (equal(before, wanted)) return current;
    if (equal(before, current) || equal(wanted, current)) return wanted;
    throw new Error('另一个窗口修改了相同内容。请保留你的原稿，刷新后重试。');
  }

  function mergeMap(before = {}, wanted = {}, current = {}, reconcile = mergeEntry) {
    const result = Object.assign(Object.create(null), current);
    for (const key of new Set([...Object.keys(before), ...Object.keys(wanted)])) {
      if (equal(before[key], wanted[key])) continue;
      const value = reconcile(before[key], wanted[key], current[key]);
      if (value === undefined) delete result[key];
      else result[key] = value;
    }
    return result;
  }

  function mergeStoredValue(key, before, wanted, current) {
    // Active bank and navigation checkpoints track the last window used.
    if (key === 'activeBankId' || key.startsWith('session_')) return wanted;
    if (equal(before, current)) return wanted;
    if (equal(before, wanted)) return current;
    if (key === 'banks' || key === 'examHistory') {
      const byId = rows => Object.fromEntries((rows || []).map(r => [r.id, r]));
      const merged = mergeMap(byId(before), byId(wanted), byId(current));
      const order = new Set([...(wanted || []), ...(current || [])].map(r => r.id));
      const rows = Array.from(order).filter(id => Object.hasOwn(merged, id)).map(id => merged[id]);
      return key === 'examHistory' ? rows.sort((a, b) => b.date - a.date).slice(0, 60) : rows;
    }
    if (key === 'recordsByBank') {
      return mergeMap(before || {}, wanted || {}, current || {}, (b, w, c) => {
        if (w === undefined || (b !== undefined && c === undefined)) return mergeEntry(b, w, c);
        return mergeMap(b || {}, w, c || {});
      });
    }
    if (key === 'dailyStats') {
      return mergeMap(before || {}, wanted || {}, current || {}, (b, w, c) => {
        if (!w || !c) return mergeEntry(b, w, c);
        return {
          answered: c.answered + w.answered - (b?.answered || 0),
          correct: c.correct + w.correct - (b?.correct || 0)
        };
      });
    }
    if (key === 'settings') {
      return mergeMap({ ...DEFAULT_SETTINGS, ...before }, wanted, { ...DEFAULT_SETTINGS, ...current });
    }
    return mergeMap(before || {}, wanted || {}, current || {});
  }

  async function writeChanges(changes) {
    const db = await openDB();
    const keys = Object.keys(changes);
    const merge = (key, current) => mergeStoredValue(key, baseline.get(key) ?? null, changes[key], current);
    if (!db) {
      const write = () => {
        const stored = fallbackState();
        for (const key of keys) {
          stored[key] = merge(key, Object.hasOwn(stored, key) ? stored[key] : legacyValue(key));
        }
        global.localStorage.setItem(FALLBACK_KEY, JSON.stringify(stored));
      };
      if (global.navigator?.locks) await global.navigator.locks.request(DB_NAME, write);
      else write();
    } else {
      await new Promise((resolve, reject) => {
        const tx = db.transaction(STORE_NAME, 'readwrite');
        const store = tx.objectStore(STORE_NAME);
        let cause;
        for (const key of keys) {
          const req = store.get(key);
          req.onsuccess = () => {
            try {
              const current = req.result === undefined ? legacyValue(key) : req.result;
              store.put(merge(key, current), key);
            } catch (err) {
              cause = err;
              tx.abort();
            }
          };
        }
        tx.onabort = () => reject(cause || tx.error || new Error('本地保存事务中止'));
        tx.oncomplete = resolve;
      });
    }
    // Only remember what this window has seen. Other windows may own additional entries.
    for (const key of keys) baseline.set(key, changes[key]);
  }

  function saveState(values) {
    const changes = JSON.parse(JSON.stringify(values));
    const write = writeQueue.then(() => writeChanges(changes));
    writeQueue = write.catch(() => {});
    return write.catch(err => {
      const failure = new Error('本地保存失败：' + err.message);
      failure.name = 'QuizStorageError';
      global.dispatchEvent?.(new CustomEvent('quiz-storage-error', { detail: failure.message }));
      throw failure;
    });
  }

  const DEFAULT_SETTINGS = {
    theme: 'light', // 'light' | 'sepia' | 'dark'
    autoNextOnCorrect: true,
    autoNextDelayMs: 550,
    shuffleOptions: false,
    autoRemoveWrongOnCorrect: false,
    masteryStreakTarget: 1,
    fontSize: 'md', // 'sm' | 'md' | 'lg'
    soundEnabled: false,
    examTitle: '',
    examDate: '',
    // GitHub Private Gist Sync
    gistToken: '',
    gistId: '',
    autoGistSync: true,
    lastSyncAt: 0,
    loadedBuiltinIds: []
  };

  /**
   * Synchronize local state with a private GitHub Gist using Personal Access Token (gist scope).
   * Auto-discovers existing `examsprint_cloud_sync.json` gist if gistId is blank!
   */
  async function syncWithGitHubGist(localData, token, existingGistId = '') {
    const cleanToken = String(token || '').trim();
    if (!cleanToken) {
      throw new Error('请先填写 GitHub Personal Access Token（需勾选 gist 权限）');
    }

    const headers = {
      Accept: 'application/vnd.github+json',
      Authorization: 'Bearer ' + cleanToken,
      'Content-Type': 'application/json'
    };

    let gistId = String(existingGistId || '').trim();
    let remotePayload = null;

    // 1. Auto-discover existing sync gist if gistId not set
    if (!gistId) {
      const listRes = await fetch('https://api.github.com/gists?per_page=60', { headers });
      if (!listRes.ok) {
        throw new Error(
          listRes.status === 401
            ? 'GitHub Token 无效或已过期，请检查权限（需包含 gist）'
            : `连接 GitHub 失败 (${listRes.status})`
        );
      }
      const gists = await listRes.json();
      const matched = Array.isArray(gists)
        ? gists.find((g) => g && g.public === false && g.files && g.files[GIST_FILENAME])
        : null;
      if (matched) {
        gistId = matched.id;
      }
    }

    // 2. Fetch existing remote Gist content if present
    if (gistId) {
      const getRes = await fetch('https://api.github.com/gists/' + encodeURIComponent(gistId), {
        headers
      });
      if (getRes.ok) {
        const gistObj = await getRes.json();
        if (gistObj.public !== false) throw new Error('所选 Gist 公开可读，请使用 secret Gist');
        const fileEntry = gistObj.files && gistObj.files[GIST_FILENAME];
        if (fileEntry) {
          let rawJson = fileEntry.content || '';
          if (fileEntry.truncated && fileEntry.raw_url) {
            const rawRes = await fetch(fileEntry.raw_url);
            if (!rawRes.ok) throw new Error('云端备份读取失败，请稍后重试');
            rawJson = await rawRes.text();
          }
          remotePayload = global.SrsAndMerge.validateSnapshot(JSON.parse(rawJson));
        }
      } else if (getRes.status === 404) {
        gistId = '';
      } else {
        throw new Error(`读取云端 Gist 失败 (${getRes.status})`);
      }
    }

    // 3. Conflict-free bidirectional merge
    const merged = remotePayload
      ? global.SrsAndMerge.mergeFullPayload(localData, remotePayload)
      : {
          banks: localData.banks || [],
          deletedBanks: localData.deletedBanks || {},
          recordsByBank: localData.recordsByBank || {},
          dailyStats: localData.dailyStats || {},
          examHistory: localData.examHistory || [],
          syncedAt: Date.now()
        };

    const serialized = JSON.stringify(
      {
        version: 3,
        updatedAt: merged.syncedAt,
        ...merged
      },
      null,
      2
    );

    // 4. Push merged snapshot back to secret Gist
    if (gistId) {
      const patchRes = await fetch('https://api.github.com/gists/' + encodeURIComponent(gistId), {
        method: 'PATCH',
        headers,
        body: JSON.stringify({
          description: 'ExamSprint 极速刷题宝 · 多设备私有云同步数据',
          files: {
            [GIST_FILENAME]: { content: serialized }
          }
        })
      });
      if (!patchRes.ok) {
        throw new Error(`上传同步数据失败 (${patchRes.status})`);
      }
    } else {
      const createRes = await fetch('https://api.github.com/gists', {
        method: 'POST',
        headers,
        body: JSON.stringify({
          description: 'ExamSprint 极速刷题宝 · 多设备私有云同步数据',
          public: false,
          files: {
            [GIST_FILENAME]: { content: serialized }
          }
        })
      });
      if (!createRes.ok) {
        throw new Error(`创建私有同步 Gist 失败 (${createRes.status})，请确认 Token 勾选了 gist 权限`);
      }
      const created = await createRes.json();
      gistId = created.id;
    }

    return {
      gistId,
      merged
    };
  }

  const QuizStorage = {
    DEFAULT_SETTINGS,
    createEmptyRecord: global.SrsAndMerge.createEmptyRecord,
    syncWithGitHubGist,

    async loadAll(remember = true) {
      await writeQueue;
      const keys = ['banks', 'deletedBanks', 'recordsByBank', 'dailyStats', 'settings', 'examHistory', 'activeBankId'];
      const values = await readKeys(await openDB(), keys);
      if (remember) keys.forEach((k, i) => baseline.set(k, JSON.parse(JSON.stringify(values[i]))));
      const [banks, deletedBanks, recordsByBank, dailyStats, settings, examHistory, activeBankId] = values;
      return {
        banks: banks || [], deletedBanks: deletedBanks || {}, recordsByBank: recordsByBank || {},
        dailyStats: dailyStats || {}, settings: { ...DEFAULT_SETTINGS, ...settings },
        examHistory: examHistory || [], activeBankId: activeBankId || null
      };
    },

    saveState,
    saveBanks: banks => saveState({ banks }),
    saveDeletedBanks: deletedBanks => saveState({ deletedBanks }),
    saveRecords: recordsByBank => saveState({ recordsByBank }),
    saveDailyStats: dailyStats => saveState({ dailyStats }),
    saveExamHistory: examHistory => saveState({ examHistory }),
    saveSettings: settings => saveState({ settings }),
    saveActiveBankId: activeBankId => saveState({ activeBankId }),
    saveSession: (bankId, session) => saveState({ ['session_' + bankId]: session }),
    async loadSession(bankId) {
      if (!bankId) return null;
      await writeQueue;
      const [session] = await readKeys(await openDB(), ['session_' + bankId]);
      return session;
    },
    clearSession: bankId => saveState({ ['session_' + bankId]: null })
  };

  global.QuizStorage = QuizStorage;
})(typeof window !== 'undefined' ? window : globalThis);
