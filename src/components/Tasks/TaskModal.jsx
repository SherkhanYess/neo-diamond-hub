import { useState } from 'react'
import { useSession } from '../../context/SessionContext'
import { useToast } from '../common/Toast'
import ConfirmDialog from '../common/ConfirmDialog'
import { createTask, updateTask, deleteTask } from '../../lib/api/tasks'
import { COLUMNS } from '../../lib/tasks'

/**
 * Карточка задачи: новая (task без id — можно передать status, title, tag_ids) или существующая.
 * onSaved(saved) / onSaved(null, removedId).
 */
export default function TaskModal({ task, tags, people, nextPosition = 1, onClose, onSaved, subtitle }) {
  const { profile } = useSession()
  const toast = useToast()
  const isNew = !task.id
  const [form, setForm] = useState({
    title: task.title ?? '',
    description: task.description ?? '',
    status: task.status ?? 'todo',
    owner_id: task.owner_id ?? '',
    due_date: task.due_date ?? '',
    tag_ids: task.tag_ids ?? [],
    checklist: Array.isArray(task.checklist) ? task.checklist : [],
  })
  const [item, setItem] = useState('')
  const [busy, setBusy] = useState(false)
  const [confirmDel, setConfirmDel] = useState(false)
  const set = (k, v) => setForm((s) => ({ ...s, [k]: v }))
  const toggleTag = (id) => set('tag_ids', form.tag_ids.includes(id) ? form.tag_ids.filter((x) => x !== id) : [...form.tag_ids, id])
  const addItem = () => {
    if (!item.trim()) return
    set('checklist', [...form.checklist, { text: item.trim(), done: false }])
    setItem('')
  }

  const save = async () => {
    if (!form.title.trim()) {
      toast.show({ message: 'Напишите, что нужно сделать.' })
      return
    }
    setBusy(true)
    const payload = {
      title: form.title.trim(),
      description: form.description.trim(),
      status: form.status,
      owner_id: form.owner_id || null,
      due_date: form.due_date || null,
      tag_ids: form.tag_ids,
      checklist: form.checklist,
    }
    try {
      const statusChanged = !isNew && form.status !== task.status
      const saved = isNew
        ? await createTask({ ...payload, position: nextPosition }, profile?.id)
        : await updateTask(task.id, statusChanged ? { ...payload, position: nextPosition } : payload, profile?.id)
      onSaved?.(saved)
      onClose()
    } catch (e) {
      toast.show({ message: `Не удалось сохранить: ${e.message}` })
    } finally {
      setBusy(false)
    }
  }

  const remove = async () => {
    try {
      await deleteTask(task.id, profile?.id)
      onSaved?.(null, task.id)
      onClose()
    } catch (e) {
      toast.show({ message: `Не удалось удалить: ${e.message}` })
    }
  }

  return (
    <>
    <div className="confirm__backdrop" onClick={onClose}>
      <div className="confirm task-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <h3 className="confirm__title">{isNew ? 'Новая задача' : 'Задача'}</h3>
        {subtitle && <p className="task-modal__sub">{subtitle}</p>}
        <div className="field">
          <label>Что сделать</label>
          <input className="input" autoFocus={isNew} value={form.title} onChange={(e) => set('title', e.target.value)} />
        </div>
        <div className="field">
          <label>Описание</label>
          <textarea className="input task-modal__text" rows={4} value={form.description} onChange={(e) => set('description', e.target.value)} />
        </div>
        <div className="field">
          <label>Теги</label>
          <div className="tasks__tags">
            {tags.map((t) => (
              <button
                key={t.id}
                type="button"
                className={`tasks__tag ${form.tag_ids.includes(t.id) ? 'is-active' : ''}`}
                style={{ '--tag': t.color }}
                onClick={() => toggleTag(t.id)}
              >
                <i />
                {t.name}
              </button>
            ))}
          </div>
        </div>
        <div className="task-modal__row">
          <div className="field">
            <label>Колонка</label>
            <select className="select" value={form.status} onChange={(e) => set('status', e.target.value)}>
              {COLUMNS.map((c) => (
                <option key={c.key} value={c.key}>
                  {c.label}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Ответственный</label>
            <select className="select" value={form.owner_id} onChange={(e) => set('owner_id', e.target.value)}>
              <option value="">Не назначен</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.full_name}
                </option>
              ))}
            </select>
          </div>
          <div className="field">
            <label>Срок</label>
            <input className="input" type="date" value={form.due_date} onChange={(e) => set('due_date', e.target.value)} />
          </div>
        </div>
        <div className="field">
          <label>Чек-лист</label>
          {form.checklist.map((x, i) => (
            <div className="task-modal__item" key={i}>
              <label>
                <input
                  type="checkbox"
                  checked={!!x.done}
                  onChange={() => set('checklist', form.checklist.map((y, j) => (j === i ? { ...y, done: !y.done } : y)))}
                />
                <span className={x.done ? 'is-done' : ''}>{x.text}</span>
              </label>
              <button type="button" className="task-modal__x" aria-label="Убрать пункт" onClick={() => set('checklist', form.checklist.filter((_, j) => j !== i))}>
                ×
              </button>
            </div>
          ))}
          <div className="task-modal__add">
            <input
              className="input"
              placeholder="Новый пункт"
              value={item}
              onChange={(e) => setItem(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && (e.preventDefault(), addItem())}
            />
            <button type="button" className="btn btn--ghost" onClick={addItem}>
              Добавить
            </button>
          </div>
        </div>
        <div className="confirm__actions">
          {!isNew && (
            <button className="btn btn--ghost task-modal__del" onClick={() => setConfirmDel(true)}>
              Удалить
            </button>
          )}
          <button className="btn btn--ghost" onClick={onClose}>
            Отмена
          </button>
          <button className="btn btn--primary" disabled={busy} onClick={save}>
            {isNew ? 'Создать' : 'Сохранить'}
          </button>
        </div>
      </div>
    </div>
      <ConfirmDialog
        open={confirmDel}
        title="Удалить задачу?"
        message={`«${task.title}» пропадёт с доски у всех. Вернуть будет нельзя.`}
        confirmLabel="Удалить"
        danger
        onConfirm={remove}
        onCancel={() => setConfirmDel(false)}
      />
    </>
  )
}
