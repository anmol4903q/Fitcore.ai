// The original screens use synchronous getters. Keep their working copy in this
// tab and persist changes in rows owned by the verified user. Never adopt a
// browser-wide cache from an earlier release: its owner cannot be established.
(() => {
  let active = null;

  function notify(failed) {
    window.dispatchEvent(new CustomEvent('fitcore-save-status', {detail: {failed}}));
  }

  async function open(uid) {
    if (active?.uid === uid && active.loaded) return;
    const account = {uid, values: new Map(), pending: new Map(), saving: null, loaded: false};
    active = account;
    const db = window.getSupabase();
    const {data, error} = await db.from('account_page_state').select('key,value').eq('user_id', uid);
    if (error) throw new Error('Could not load your account. Check the connection and Fitcore database setup.');
    if (account !== active) throw new Error('The account changed. Please sign in again.');
    account.values = new Map(data.map(row => [row.key, row.value]));
    account.loaded = true;
    notify(false);
  }

  async function writePending(account) {
    const db = window.getSupabase();
    while (active === account && account.pending.size) {
      const [key, change] = account.pending.entries().next().value;
      if (change.edit) {
        // A lost response must retry the same edit, even if another tab has written since.
        const {data, error} = await db.rpc('fitcore_change_log', change.edit);
        if (error || !data || typeof data !== 'object' || Array.isArray(data)) {
          throw new Error('Could not confirm the log change.');
        }
        if (active !== account) return;
        account.pending.delete(key);
        const newer = [...account.pending.values()].some(item => item.logKey === change.logKey);
        if (!newer) {
          account.values.set(change.logKey, JSON.stringify(data));
          window.dispatchEvent(new CustomEvent('fitcore-log-saved', {detail: {key: change.logKey}}));
        }
        continue;
      }
      const table = db.from('account_page_state');
      const result = change.value === null
        ? await table.delete().eq('user_id', account.uid).eq('key', key)
        : await table.upsert({user_id: account.uid, key, value: change.value}, {onConflict: 'user_id,key'});
      if (result.error) throw new Error('Some changes could not be saved.');
      if (account.pending.get(key) === change) account.pending.delete(key);
    }
  }

  function flush() {
    const account = active;
    if (!account?.loaded) return Promise.resolve();
    if (!account.saving && account.pending.size) {
      account.saving = writePending(account)
        .then(() => { if (active === account) notify(false); })
        .catch(error => { if (active === account) notify(true); throw error; })
        .finally(() => { account.saving = null; });
    }
    return account.saving || Promise.resolve();
  }

  function forPage() {
    const account = active;
    function change(key, value) {
      if (!account?.loaded || account !== active) throw new Error('Sign in to save changes.');
      if (value === account.values.get(key) || (value === null && !account.values.has(key))) return;
      if (value === null) account.values.delete(key);
      else account.values.set(key, value);
      account.pending.set(key, {value});
      flush().catch(() => {}); // A visible Retry control in the shell handles failures.
    }
    return {
      getItem: key => account?.loaded && account === active ? account.values.get(key) ?? null : null,
      // The clear-chat RPC already deleted this row. Drop only our stale copy
      // without issuing another delete that could erase a later update.
      forgetCleared(key, previous) {
        if (account?.loaded && account === active && !account.pending.has(key) &&
            account.values.get(key) === previous) account.values.delete(key);
      },
      editLog(day, action, item, optimistic) {
        if (!account?.loaded || account !== active) throw new Error('Sign in to save changes.');
        const logKey = ['drink', 'undo_drink'].includes(action) ? 'fitcore_water_v1' : 'fitcore_food_log_v1';
        const id = crypto.randomUUID();
        account.values.set(logKey, JSON.stringify(optimistic));
        account.pending.set(id, {logKey, edit: {
          p_day: day, p_action: action, p_item: item, p_request: id
        }});
        return flush();
      },
      setItem: (key, value) => change(key, String(value)),
      removeItem: key => change(key, null)
    };
  }

  window.FitcoreStorage = {open, flush, forPage, clear() {
    if (active) { active.values.clear(); active.pending.clear(); }
    active = null;
    notify(false);
  }};
})();
