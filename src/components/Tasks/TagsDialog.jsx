import { useState } from 'react'
import { useToast } from '../common/Toast'
import { saveTag, deleteTag } from '../../lib/api/tasks'
import { TAG_COLORS } from '../../lib/tasks'

// Теги доски: название и цвет. Удалённый тег просто пропадает с карточек.
export default function TagsDialog({ tags, onClose, onChanged }) {
  const toast = useToast()
  const [rows, setRows] = useState(tags.map((t) => ({ ...t })))
  const [busy, setBusy] = useState(false)
  const set = (i, patch) => setRows((rs) => rs.map((r, j) => (j === i ? { ...r, ...patch } : r)))

  const save = async () => {
    if (rows.some((r) => !r.name.trim())) {
      toast.show({ message: 'У каждого тега должно быть название.' })
      return
    }
    setBusy(true)
    try {
      const keep = new Set(rows.filter((r) => r.id).map((r) => r.id))
      for (const t of tags) if (!keep.has(t.id)) await deleteTag(t.id)
      for (const [i, r] of rows.entries()) await saveTag({ ...r, sort: i + 1 })
      onChanged?.()
      onClose()
    } catch (e) {
      toast.show({ message: `Не удалось сохранить: ${e.message}` })
    } finally {
      setBusy(false)
    }
  }

  return (
    <div className="confirm__backdrop" onClick={onClose}>
      <div className="confirm task-modal" role="dialog" aria-modal="true" onClick={(e) => e.stopPropagation()}>
        <h3 className="confirm__title">Теги</h3>
        <p className="task-modal__sub">Цвет тега — полоска на карточке. Так по доске сразу видно, чья задача.</p>
        {rows.map((r, i) => (
          <div className="tags-dlg__row" key={r.id ?? `new${i}`}>
            <input className="input" value={r.name} placeholder="Название" onChange={(e) => set(i, { name: e.target.value })} />
            <div className="tags-dlg__colors">
              {TAG_COLORS.map((c) => (
                <button
                  key={c}
                  type="button"
                  className={`tags-dlg__color ${r.color === c ? 'is-active' : ''}`}
                  style={{ background: c }}
                  aria-label={`Цвет ${c}`}
                  onClick={() => set(i, { color: c })}
                />
              ))}
            </div>
            <button type="button" className="task-modal__x" aria-label="Удалить тег" onClick={() => setRows((rs) => rs.filter((_, j) => j !== i))}>
              ×
            </button>
          </div>
        ))}
        <button
          type="button"
          className="btn btn--ghost"
          onClick={() => setRows((rs) => [...rs, { name: '', color: TAG_COLORS[rs.length % TAG_COLORS.length] }])}
        >
          + Новый тег
        </button>
        <div className="confirm__actions">
          <button className="btn btn--ghost" onClick={onClose}>
            Отмена
          </button>
          <button className="btn btn--primary" disabled={busy} onClick={save}>
            Сохранить
          </button>
        </div>
      </div>
    </div>
  )
}
