'use client'
/**
 * Spanish screen mode. For users whose profile language is Spanish (user_profiles.ui_language = 'es'),
 * every English label on screen shows as "Español (English)". It watches the page, so new screens,
 * pop-ups and re-renders are covered too. Text people type (names, notes, SKUs) is left alone.
 */
import { useEffect } from 'react'
import { createSupabaseBrowserClient } from '@/lib/supabase'
import { uiEs } from '@/lib/uiSpanish'

const SKIP = new Set(['SCRIPT', 'STYLE', 'TEXTAREA', 'INPUT', 'SELECT', 'CODE', 'PRE', 'NOSCRIPT'])
const ATTRS = ['placeholder', 'title', 'aria-label'] as const

export default function SpanishUI() {
  useEffect(() => {
    let obs: MutationObserver | null = null
    let raf = 0
    let alive = true
    const done = new WeakMap<Node, string>()            // text node -> what we last wrote into it
    const doneAttr = new WeakMap<Element, Record<string, string>>()

    const both = (en: string, es: string) => `${es} (${en.trim().replace(/^[^A-Za-z0-9(]+/, '').replace(/[\s:…→↗]+$/, '')})`

    const skip = (el: Element | null) => {
      for (let e = el; e; e = e.parentElement) {
        if (SKIP.has(e.tagName) || (e as HTMLElement).isContentEditable || e.hasAttribute('data-no-translate')) return true
      }
      return false
    }

    const doText = (n: Text) => {
      const v = n.nodeValue || ''
      if (done.get(n) === v) return
      const es = uiEs(v)
      if (!es || skip(n.parentElement)) return
      const lead = v.match(/^\s*/)?.[0] || '', trail = v.match(/\s*$/)?.[0] || ''
      const out = lead + both(v, es) + trail
      done.set(n, out)
      n.nodeValue = out
    }

    const doAttrs = (el: Element) => {
      if (skip(el.parentElement)) return
      const mem = doneAttr.get(el) || {}
      for (const a of ATTRS) {
        const v = el.getAttribute(a)
        if (!v || mem[a] === v) continue
        const es = uiEs(v)
        if (!es) continue
        const out = both(v, es)
        mem[a] = out
        el.setAttribute(a, out)
      }
      doneAttr.set(el, mem)
    }

    const walk = (root: Node) => {
      if (root.nodeType === Node.TEXT_NODE) { doText(root as Text); return }
      if (root.nodeType !== Node.ELEMENT_NODE) return
      const el = root as Element
      if (el.tagName === 'SELECT' || el.tagName === 'OPTION') {   // translate option labels in dropdowns
        const sel = el.tagName === 'SELECT' ? el : el.parentElement
        if (sel && !skip(sel.parentElement)) sel.querySelectorAll('option').forEach(o => { const v = o.textContent || ''; const es = uiEs(v); if (es) { const out = both(v, es); done.set(o, out); o.textContent = out } })
        return
      }
      if (SKIP.has(el.tagName) && el.tagName !== 'INPUT' && el.tagName !== 'TEXTAREA') return
      doAttrs(el)
      const tw = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT)
      let n: Node | null = tw.currentNode
      while (n) {
        if (n.nodeType === Node.TEXT_NODE) doText(n as Text)
        else if (n !== el) {
          const e = n as Element
          if (e.tagName === 'SELECT') walk(e)
          else if (ATTRS.some(a => e.hasAttribute(a))) doAttrs(e)
        }
        n = tw.nextNode()
      }
    }

    const pending = new Set<Node>()
    const flush = () => {
      raf = 0
      const list = Array.from(pending); pending.clear()
      for (const n of list) if (n.isConnected) walk(n)
    }
    const queue = (n: Node) => { pending.add(n); if (!raf) raf = requestAnimationFrame(flush) }

    const start = () => {
      document.documentElement.lang = 'es'
      walk(document.body)
      obs = new MutationObserver(muts => {
        for (const m of muts) {
          if (m.type === 'characterData') queue(m.target)
          else if (m.type === 'attributes') queue(m.target)
          else m.addedNodes.forEach(queue)
        }
      })
      obs.observe(document.body, { subtree: true, childList: true, characterData: true, attributes: true, attributeFilter: [...ATTRS] })
    }

    const sb = createSupabaseBrowserClient()
    sb.auth.getUser().then(async ({ data }) => {
      const email = data.user?.email
      if (!email || !alive) return
      const { data: p } = await sb.from('user_profiles').select('ui_language').eq('email', email).maybeSingle()
      if (alive && p?.ui_language === 'es') start()
    })

    return () => { alive = false; obs?.disconnect(); if (raf) cancelAnimationFrame(raf) }
  }, [])
  return null
}
