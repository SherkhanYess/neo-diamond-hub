import { useState, useEffect, useCallback } from 'react'
import DataTable from '../common/DataTable'
import ConfirmDialog from '../common/ConfirmDialog'
import { useSession } from '../../context/SessionContext'
import { useToast } from '../common/Toast'
import {
  listProfiles,
  setActive,
  updateProfile,
  listProfileBranches,
  setProfileBranches,
  createUser,
  updateUserLogin,
  deleteUser,
  listUserEmails,
} from '../../lib/api/profiles'
import { listRoles } from '../../lib/api/roles'
import { listRef } from '../../lib/api/references'

const EMPTY_NEW = { email: '', full_name: '', password: '', role_id: '', branch_ids: [] }

/** Пароль для приглашения: 12 знаков без похожих букв (0/O, 1/l). */
export function makePassword(len = 12) {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnpqrstuvwxyz23456789'
  const buf = new Uint32Array(len)
  crypto.getRandomValues(buf)
  return Array.from(buf, (x) => abc[x % abc.length]).join('')
}

/** Текст приглашения: ссылка, логин, пароль. */
export function inviteText({ origin, email, password, name, roleName }) {
  return [
    `${name ? `${name}, з` : 'З'}дравствуйте! Доступ к информационному центру Neo Diamond${roleName ? ` (${roleName})` : ''}:`,
    `Ссылка: ${origin}`,
    `Логин: ${email}`,
    `Пароль: ${password}`,
  ].join('\n')
}

export default function Users() {
  const { profile } = useSession()
  const actorId = profile?.id
  const toast = useToast()
  const [profiles, setProfiles] = useState([])
  const [roles, setRoles] = useState([])
  const [branches, setBranches] = useState([])
  const [editing, setEditing] = useState(null)
  const [editBranches, setEditBranches] = useState([])
  const [creating, setCreating] = useState(null) // new-user form state or null
  const [newErr, setNewErr] = useState(null)
  const [invite, setInvite] = useState(null) // текст приглашения после создания / смены пароля
  const [busy, setBusy] = useState(false)
  const [emails, setEmails] = useState(new Map())
  const [editErr, setEditErr] = useState(null)
  const [confirm, setConfirm] = useState(null)

  const load = useCallback(async () => {
    const [p, r, b, e] = await Promise.all([listProfiles(), listRoles(), listRef('branches'), listUserEmails()])
    setEmails(e)
    setProfiles(p)
    setRoles(r)
    setBranches(b)
  }, [])
  useEffect(() => {
    load()
  }, [load])

  const openEdit = async (row) => {
    setEditErr(null)
    setEditing({ ...row, email: emails.get(row.id)?.email ?? '', password: '' })
    setEditBranches(await listProfileBranches(row.id))
  }

  const saveEdit = async () => {
    setEditErr(null)
    const email = (editing.email || '').trim()
    const oldEmail = emails.get(editing.id)?.email ?? ''
    if (editing.password && editing.password.length < 8) {
      setEditErr('Пароль не короче 8 символов (или оставьте пустым).')
      return
    }
    setBusy(true)
    try {
      const emailChanged = email && email.toLowerCase() !== oldEmail.toLowerCase()
      if (emailChanged || editing.password) {
        await updateUserLogin(editing.id, { email: emailChanged ? email : undefined, password: editing.password || undefined })
      }
      await updateProfile(editing.id, { role_id: editing.role?.id ?? editing.role_id ?? null, full_name: editing.full_name }, actorId)
      await setProfileBranches(editing.id, editBranches, actorId)
      if (editing.password) {
        const roleName = roles.find((r) => r.id === (editing.role?.id ?? editing.role_id))?.name ?? ''
        setInvite(inviteText({ origin: window.location.origin, email: email || oldEmail, password: editing.password, name: (editing.full_name || '').trim(), roleName }))
      }
      setEditing(null)
      await load()
      toast.show({ message: 'Сохранено.' })
    } catch (e) {
      setEditErr(e.message)
    } finally {
      setBusy(false)
    }
  }

  const askDelete = (row) =>
    setConfirm({
      title: `Удалить пользователя «${row.full_name || emails.get(row.id)?.email || '—'}»?`,
      message:
        'Вход будет закрыт, email освободится — его можно будет выдать заново. Если у человека есть история (сделки, планы, изменения), она останется в отчётах под его именем, а из списка пользователей он пропадёт. Вернуть удалённого нельзя — только создать заново.',
      onConfirm: async () => {
        setConfirm(null)
        try {
          const r = await deleteUser(row.id)
          await load()
          toast.show({ message: r?.mode === 'full' ? 'Пользователь удалён.' : 'Пользователь удалён, его история в отчётах сохранена.' })
        } catch (e) {
          toast.show({ message: e.message })
        }
      },
    })

  const toggle = async (row) => {
    await setActive(row.id, !row.is_active, actorId)
    await load()
  }

  const submitNew = async () => {
    setNewErr(null)
    if (!creating.email.trim() || creating.password.length < 8) {
      setNewErr('Укажите email и пароль не короче 8 символов.')
      return
    }
    setBusy(true)
    try {
      await createUser({
        email: creating.email.trim(),
        full_name: creating.full_name.trim(),
        password: creating.password,
        role_id: creating.role_id || null,
        branch_ids: creating.branch_ids,
      })
      const roleName = roles.find((r) => r.id === creating.role_id)?.name ?? ''
      setInvite(inviteText({ origin: window.location.origin, email: creating.email.trim(), password: creating.password, name: creating.full_name.trim(), roleName }))
      setCreating(null)
      await load()
      toast.show({ message: 'Пользователь создан.' })
    } catch (e) {
      setNewErr(e.message)
    } finally {
      setBusy(false)
    }
  }

  const columns = [
    { key: 'full_name', label: 'Имя', render: (r) => r.full_name || '—' },
    { key: 'email', label: 'Email', render: (r) => emails.get(r.id)?.email ?? '—' },
    { key: 'role', label: 'Роль', render: (r) => r.role?.name ?? '—' },
    { key: 'is_active', label: 'Статус', render: (r) => (r.is_active ? 'Активен' : 'Отключён') },
  ]

  return (
    <div className="crud">
      <div className="crud__toolbar">
        <p style={{ color: 'var(--ink-400)', fontSize: 13, margin: 0 }}>
          Создавайте пользователей прямо здесь. «Отключить» — временно закрыть вход; «Удалить» — убрать человека совсем (его сделки и планы в отчётах останутся).
        </p>
        <button className="btn btn--primary" style={{ marginLeft: 'auto' }} onClick={() => { setCreating({ ...EMPTY_NEW }); setNewErr(null) }}>
          + Пользователь
        </button>
      </div>
      <DataTable
        columns={columns}
        rows={profiles}
        emptyText="Пока нет пользователей."
        actions={(row) => (
          <>
            <button className="crud__link" onClick={() => openEdit(row)}>
              Изменить
            </button>
            <button className="crud__link" onClick={() => toggle(row)}>
              {row.is_active ? 'Отключить' : 'Включить'}
            </button>
            {row.id !== actorId && (
              <button className="crud__link crud__link--danger" onClick={() => askDelete(row)}>
                Удалить
              </button>
            )}
          </>
        )}
      />

      {creating && (
        <div className="confirm__backdrop" onClick={() => !busy && setCreating(null)}>
          <div className="confirm" onClick={(e) => e.stopPropagation()}>
            <h3 className="confirm__title">Новый пользователь</h3>
            <div className="field">
              <label>Email</label>
              <input className="input" type="email" value={creating.email} onChange={(e) => setCreating((s) => ({ ...s, email: e.target.value }))} />
            </div>
            <div className="field">
              <label>Имя</label>
              <input className="input" value={creating.full_name} onChange={(e) => setCreating((s) => ({ ...s, full_name: e.target.value }))} />
            </div>
            <div className="field">
              <label>Пароль (не короче 8 символов)</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input className="input" type="text" value={creating.password} onChange={(e) => setCreating((s) => ({ ...s, password: e.target.value }))} />
                <button type="button" className="btn" onClick={() => setCreating((s) => ({ ...s, password: makePassword() }))}>
                  Сгенерировать
                </button>
              </div>
            </div>
            <div className="field">
              <label>Роль</label>
              <select className="select" value={creating.role_id} onChange={(e) => setCreating((s) => ({ ...s, role_id: e.target.value }))}>
                <option value="">— не выбрано —</option>
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>{r.name}</option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Филиалы (пусто = по области роли)</label>
              <div className="roles__branches">
                {branches.map((b) => (
                  <label key={b.id}>
                    <input
                      type="checkbox"
                      checked={creating.branch_ids.includes(b.id)}
                      onChange={() =>
                        setCreating((s) => ({
                          ...s,
                          branch_ids: s.branch_ids.includes(b.id) ? s.branch_ids.filter((x) => x !== b.id) : [...s.branch_ids, b.id],
                        }))
                      }
                    />
                    {b.name}
                  </label>
                ))}
              </div>
            </div>
            {newErr && <p className="form-error">{newErr}</p>}
            <div className="confirm__actions">
              <button className="btn btn--ghost" onClick={() => setCreating(null)} disabled={busy}>Отмена</button>
              <button className="btn btn--primary" onClick={submitNew} disabled={busy}>{busy ? 'Создаём…' : 'Создать'}</button>
            </div>
          </div>
        </div>
      )}

      {editing && (
        <div className="confirm__backdrop" onClick={() => !busy && setEditing(null)}>
          <div className="confirm" onClick={(e) => e.stopPropagation()}>
            <h3 className="confirm__title">{editing.full_name || 'Пользователь'}</h3>
            <div className="field">
              <label>Имя</label>
              <input
                className="input"
                value={editing.full_name || ''}
                onChange={(e) => setEditing((s) => ({ ...s, full_name: e.target.value }))}
              />
            </div>
            <div className="field">
              <label>Email (логин)</label>
              <input className="input" type="email" value={editing.email} onChange={(e) => setEditing((s) => ({ ...s, email: e.target.value }))} />
            </div>
            <div className="field">
              <label>Новый пароль (пусто — не менять)</label>
              <div style={{ display: 'flex', gap: 8 }}>
                <input className="input" type="text" value={editing.password} onChange={(e) => setEditing((s) => ({ ...s, password: e.target.value }))} />
                <button type="button" className="btn" onClick={() => setEditing((s) => ({ ...s, password: makePassword() }))}>
                  Сгенерировать
                </button>
              </div>
            </div>
            <div className="field">
              <label>Роль</label>
              <select
                className="select"
                value={editing.role?.id ?? editing.role_id ?? ''}
                onChange={(e) => setEditing((s) => ({ ...s, role: { id: e.target.value }, role_id: e.target.value }))}
              >
                <option value="">— не выбрано —</option>
                {roles.map((r) => (
                  <option key={r.id} value={r.id}>
                    {r.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="field">
              <label>Филиалы (пусто = по области роли)</label>
              <div className="roles__branches">
                {branches.map((b) => (
                  <label key={b.id}>
                    <input
                      type="checkbox"
                      checked={editBranches.includes(b.id)}
                      onChange={() =>
                        setEditBranches((s) => (s.includes(b.id) ? s.filter((x) => x !== b.id) : [...s, b.id]))
                      }
                    />
                    {b.name}
                  </label>
                ))}
              </div>
            </div>
            {editErr && <p className="form-error">{editErr}</p>}
            <div className="confirm__actions">
              <button className="btn btn--ghost" onClick={() => setEditing(null)} disabled={busy}>
                Отмена
              </button>
              <button className="btn btn--primary" onClick={saveEdit} disabled={busy}>
                {busy ? 'Сохраняем…' : 'Сохранить'}
              </button>
            </div>
          </div>
        </div>
      )}
      {invite && (
        <div className="confirm__backdrop" onClick={() => setInvite(null)}>
          <div className="confirm" onClick={(e) => e.stopPropagation()}>
            <h3 className="confirm__title">Отправьте доступ</h3>
            <p style={{ color: 'var(--ink-400)', fontSize: 13, margin: '0 0 8px' }}>
              Пароль показывается только сейчас. Скопируйте и отправьте человеку лично (WhatsApp, Telegram).
            </p>
            <textarea className="input" readOnly rows={5} value={invite} style={{ width: '100%', fontFamily: 'inherit' }} onFocus={(e) => e.target.select()} />
            <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', marginTop: 12 }}>
              <button
                className="btn btn--primary"
                onClick={async () => {
                  try {
                    await navigator.clipboard.writeText(invite)
                    toast.show({ message: 'Скопировано.' })
                  } catch {
                    toast.show({ message: 'Выделите текст и скопируйте вручную.' })
                  }
                }}
              >
                Скопировать
              </button>
              <button className="btn" onClick={() => setInvite(null)}>
                Готово
              </button>
            </div>
          </div>
        </div>
      )}
      <ConfirmDialog
        open={!!confirm}
        title={confirm?.title}
        message={confirm?.message}
        confirmLabel="Удалить"
        danger
        onConfirm={confirm?.onConfirm}
        onCancel={() => setConfirm(null)}
      />
    </div>
  )
}
