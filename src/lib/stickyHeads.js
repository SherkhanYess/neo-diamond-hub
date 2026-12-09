// Table headers that follow the page scroll.
// Tables sit in overflow-x wrappers, so CSS `position: sticky` sticks to the
// wrapper, not the page. Instead each header cell is moved down by transform
// while the table's top is under the top bar, and stops at the table's end.

export function headOffset({ top, tableTop, tableHeight, headHeight }) {
  const max = tableHeight - headHeight
  if (max <= 0) return 0
  const d = top - tableTop
  return d <= 0 ? 0 : Math.min(Math.round(d), max)
}

const FLOAT = 'is-head-floating'

export function startStickyHeads(root, getTop) {
  const ownScroll = new WeakMap() // table → true when it scrolls in its own box (modal, sheet)
  const saved = new WeakMap() // cell → inline styles before floating
  let raf = 0

  const scrollsOwn = (table) => {
    if (ownScroll.has(table)) return ownScroll.get(table)
    let own = false
    for (let el = table.parentElement; el && el !== root; el = el.parentElement) {
      const cs = getComputedStyle(el)
      if (cs.position === 'fixed' || (/(auto|scroll)/.test(cs.overflowY) && el.scrollHeight > el.clientHeight + 2)) {
        own = true
        break
      }
    }
    ownScroll.set(table, own)
    return own
  }

  const float = (cell, y) => {
    if (!saved.has(cell)) {
      const cs = getComputedStyle(cell)
      saved.set(cell, { position: cell.style.position, zIndex: cell.style.zIndex, background: cell.style.background })
      if (cs.position === 'static') cell.style.position = 'relative'
      // The corner cell also sticks left: keep it above the cells sliding under it.
      cell.style.zIndex = cs.position === 'sticky' && cs.left !== 'auto' ? '6' : '5'
      if (cs.backgroundColor === 'rgba(0, 0, 0, 0)' || cs.backgroundColor === 'transparent') {
        cell.style.background = 'var(--paper-000)'
      }
    }
    cell.style.transform = `translateY(${y}px)`
  }

  const settle = (cell) => {
    const s = saved.get(cell)
    if (!s) return
    Object.assign(cell.style, s, { transform: '' })
    saved.delete(cell)
  }

  const update = () => {
    raf = 0
    const top = getTop()
    for (const table of root.querySelectorAll('table')) {
      const head = table.tHead
      if (!head) continue
      const cells = head.querySelectorAll('th, td')
      let y = 0
      if (table.offsetParent && !scrollsOwn(table)) {
        const r = table.getBoundingClientRect()
        y = headOffset({ top, tableTop: r.top, tableHeight: r.height, headHeight: head.offsetHeight })
      }
      if (y > 0) {
        table.classList.add(FLOAT)
        cells.forEach((c) => float(c, y))
      } else if (table.classList.contains(FLOAT)) {
        table.classList.remove(FLOAT)
        cells.forEach(settle)
      }
    }
  }

  const schedule = () => {
    if (!raf) raf = requestAnimationFrame(update)
  }
  const reset = () => {
    // Layout changed: forget which tables scroll on their own.
    for (const table of root.querySelectorAll('table')) ownScroll.delete(table)
    schedule()
  }

  const mo = new MutationObserver(reset)
  mo.observe(root, { childList: true, subtree: true })
  window.addEventListener('scroll', schedule, { passive: true, capture: true })
  window.addEventListener('resize', reset)
  schedule()

  return () => {
    mo.disconnect()
    window.removeEventListener('scroll', schedule, { capture: true })
    window.removeEventListener('resize', reset)
    if (raf) cancelAnimationFrame(raf)
  }
}
