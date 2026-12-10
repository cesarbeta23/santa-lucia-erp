import { useState, useEffect, useMemo } from 'react'
import { C, Btn, Sel, Empty, SectionHeader, card, fmt } from '../components/UI.jsx'
import { supabase } from '../lib/supabase.js'

// ── CSV (separador ;, comillas dobles escapadas con "") ────────────
function parseLinea(line) {
  const out = []
  let cur = '', q = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (q) {
      if (ch === '"') {
        if (line[i + 1] === '"') { cur += '"'; i++ } else q = false
      } else cur += ch
    } else if (ch === '"') q = true
    else if (ch === ';') { out.push(cur); cur = '' }
    else cur += ch
  }
  out.push(cur)
  return out
}

function parseCSV(texto) {
  const lineas = texto.replace(/^﻿/, '').split(/\r?\n/).filter(l => l.trim() !== '')
  const cab = parseLinea(lineas[0]).map(h => h.trim())
  return lineas.slice(1).map(l => {
    const v = parseLinea(l)
    return Object.fromEntries(cab.map((h, i) => [h, (v[i] ?? '').trim()]))
  })
}

const num = s => {
  const n = parseFloat(String(s ?? '').replace(',', '.'))
  return Number.isFinite(n) ? n : 0
}

const leerArchivo = f => new Promise((res, rej) => {
  const r = new FileReader()
  r.onload = () => res(r.result)
  r.onerror = rej
  r.readAsText(f, 'utf-8')
})

const trozos = (xs, n = 200) => {
  const out = []
  for (let i = 0; i < xs.length; i += n) out.push(xs.slice(i, i + n))
  return out
}

const cant = n => new Intl.NumberFormat("es-CO", { maximumFractionDigits: 2 }).format(n || 0)
const pct = (a, b) => (b > 0 ? Math.round((a / b) * 100) : 0)

const tdS = { padding: '6px 8px', borderBottom: `1px solid ${C.g2}`, fontSize: 13, whiteSpace: 'nowrap' }
const thS = { ...tdS, background: C.g1, fontWeight: 600, textAlign: 'left', color: C.g7 }

export default function CostosObra({ dbData, toast, puedeEditar }) {
  const obras = useMemo(
    () => [...(dbData?.obras || [])].sort((a, b) => String(a.nombre).localeCompare(String(b.nombre), 'es')),
    [dbData]
  )
  const [obraId, setObraId] = useState('')
  const [tab, setTab] = useState('presupuesto')
  const [pres, setPres] = useState([])
  const [bom, setBom] = useState([])
  const [despachos, setDespachos] = useState({ unidadesPorItem: {}, sinMatch: 0 })
  const [cargando, setCargando] = useState(false)
  const [importando, setImportando] = useState(false)
  const [archPres, setArchPres] = useState(null)
  const [archBom, setArchBom] = useState(null)
  const [itemsCont, setItemsCont] = useState([])
  const [mapeoCambios, setMapeoCambios] = useState({})
  const [guardandoMapeo, setGuardandoMapeo] = useState(false)

  const editable = puedeEditar ? puedeEditar('costos') : true

  useEffect(() => { if (!obraId && obras.length) setObraId(obras[0].id) }, [obras, obraId])

  async function cargar(id) {
    if (!id) return
    setCargando(true)
    // Costeo total del proyecto: contratos de suministro de todas las torres del proyecto
    const proyIdsAll = (dbData?.proyectos || [])
      .filter(p => p.obra_id === id || (p.obras_ids || []).includes(id)).map(p => p.id)
    const contIdsAll = (dbData?.contratos || []).filter(c => proyIdsAll.includes(c.proyecto_id) && c.tipo === 'suministro').map(c => c.id)
    const [p, b, rems] = await Promise.all([
      supabase.from('obra_presupuesto_materiales').select('*, materiales(codigo,nombre,unidad,proveedor)').eq('obra_id', id),
      supabase.from('obra_bom_elementos').select('*, materiales(codigo,nombre,unidad)').eq('obra_id', id).order('item'),
      contIdsAll.length
        ? supabase.from('remisiones').select('id').in('contrato_id', contIdsAll)
        : Promise.resolve({ data: [] }),
    ])
    if (p.error || b.error || rems.error) toast?.('Error cargando Costos por obra', 'err')
    setPres(p.data || [])
    setBom(b.data || [])
    // Renglones de contrato de esta obra (por proyecto → contrato) para el mapeo al BOM
    const proyIds = (dbData?.proyectos || [])
      .filter(p => p.obra_id === id || (p.obras_ids || []).includes(id)).map(p => p.id)
    const contIds = (dbData?.contratos || []).filter(c => proyIds.includes(c.proyecto_id) && c.tipo === 'suministro').map(c => c.id)
    const ics = contIds.length
      ? await supabase.from('items_contrato').select('id, contrato_id, ref, descripcion, unidad, cantidad, bom_item').in('contrato_id', contIds)
      : { data: [] }
    setItemsCont(ics.data || [])
    setMapeoCambios({})

    // Despachos: unidades despachadas por ítem de contrato, para cruzar con el BOM
    const ids = (rems.data || []).map(r => r.id)
    let unidadesPorItem = {}, sinMatch = 0
    if (ids.length) {
      const ir = await supabase.from('items_remision').select('cantidad, item_contrato_id').in('remision_id', ids)
      const icIds = [...new Set((ir.data || []).map(x => x.item_contrato_id))]
      const ic = icIds.length
        ? await supabase.from('items_contrato').select('id, bom_item').in('id', icIds)
        : { data: [] }
      const numPorId = Object.fromEntries((ic.data || []).map(x => [x.id, x.bom_item]))
      for (const x of ir.data || []) {
        const k = numPorId[x.item_contrato_id]
        if (!k) { sinMatch += Number(x.cantidad) || 0; continue }
        unidadesPorItem[k] = (unidadesPorItem[k] || 0) + (Number(x.cantidad) || 0)
      }
    }
    setDespachos({ unidadesPorItem, sinMatch })
    setCargando(false)
  }

  useEffect(() => { cargar(obraId) }, [obraId])

  // Balance al día: recarga al abrir la pestaña Balance y al volver a la pestaña del navegador
  useEffect(() => { if (tab === 'balance' && obraId) cargar(obraId) }, [tab])
  useEffect(() => {
    const onVis = () => { if (document.visibilityState === 'visible' && obraId) cargar(obraId) }
    document.addEventListener('visibilitychange', onVis)
    return () => document.removeEventListener('visibilitychange', onVis)
  }, [obraId])

  // Ítems del BOM de la obra (uno por código), para el desplegable de mapeo
  const opcionesBom = useMemo(() => {
    const m = new Map()
    for (const b of bom) if (!m.has(b.item)) m.set(b.item, b.elemento)
    return [...m.entries()].sort((a, b) => String(a[0]).localeCompare(String(b[0]), 'es', { numeric: true }))
  }, [bom])

  async function guardarMapeo() {
    const ids = Object.keys(mapeoCambios)
    if (!ids.length) return
    setGuardandoMapeo(true)
    const res = await Promise.all(ids.map(id =>
      supabase.from('items_contrato').update({ bom_item: mapeoCambios[id] || null }).eq('id', id)
    ))
    setGuardandoMapeo(false)
    if (res.some(r => r.error)) { toast?.('Error guardando el mapeo', 'err'); return }
    toast?.(`Mapeo guardado: ${ids.length} renglones`)
    cargar(obraId)
  }

  // Presupuesto agrupado por proveedor
  const grupos = useMemo(() => {
    const g = {}
    for (const r of pres) {
      const prov = r.materiales?.proveedor || 'Sin proveedor'
      ;(g[prov] = g[prov] || []).push(r)
    }
    return Object.entries(g)
  }, [pres])
  const totalPres = pres.reduce((s, r) => s + Number(r.costo_total || 0), 0)

  // Balance: despachado por material = unidades despachadas del ítem × consumo por unidad
  const balance = useMemo(() => {
    const desp = {}
    for (const b of bom) {
      const u = despachos.unidadesPorItem[b.item] || 0
      const cod = b.materiales?.codigo
      desp[cod] = (desp[cod] || 0) + u * Number(b.consumo_por_unidad || 0)
    }
    return pres.map(r => {
      const cod = r.materiales?.codigo
      const d = desp[cod] || 0
      return {
        codigo: cod,
        nombre: r.materiales?.nombre,
        unidad: r.materiales?.unidad,
        presupuesto: Number(r.cantidad_presupuesto),
        despachado: d,
        saldo: Number(r.cantidad_presupuesto) - d,
        pct: pct(d, Number(r.cantidad_presupuesto)),
        costoPres: Number(r.costo_total || 0),
        costoDesp: d * Number(r.costo_unitario || 0),
      }
    })
  }, [pres, bom, despachos])

  // Elementos del BOM: contratadas vs despachadas
  const elementos = useMemo(() => {
    const m = {}
    for (const b of bom) {
      if (!m[b.item]) m[b.item] = { item: b.item, elemento: b.elemento, contratadas: Number(b.cantidad_contrato) }
    }
    return Object.values(m).sort((a, b) => String(a.item).localeCompare(String(b.item), 'es', { numeric: true }))
  }, [bom])

  async function importar() {
    if (!archPres || !archBom) { toast?.('Selecciona los dos CSV', 'err'); return }
    if (!obraId) return
    if (!confirm('Esto reemplaza el presupuesto y el BOM de esta obra (no toca los despachos). ¿Seguimos?')) return
    setImportando(true)
    try {
      const filasP = parseCSV(await leerArchivo(archPres))
      const filasB = parseCSV(await leerArchivo(archBom))

      // 1. Catálogo de materiales (upsert por código)
      const mats = {}
      for (const r of filasP) {
        mats[r.codigo_material] = { codigo: r.codigo_material, nombre: r.material, unidad: r.unidad, proveedor: r.proveedor }
      }
      for (const lote of trozos(Object.values(mats))) {
        const { error } = await supabase.from('materiales').upsert(lote, { onConflict: 'codigo' })
        if (error) throw error
      }
      const { data: catalogo, error: eCat } = await supabase.from('materiales').select('id, codigo')
      if (eCat) throw eCat
      const idPorCod = Object.fromEntries(catalogo.map(m => [m.codigo, m.id]))

      // 2. Validar que todo código del BOM exista en el presupuesto
      const codsP = new Set(filasP.map(r => r.codigo_material))
      const huerfanos = [...new Set(filasB.map(r => r.codigo_material).filter(c => !codsP.has(c)))]
      if (huerfanos.length) throw new Error('Códigos del BOM sin presupuesto: ' + huerfanos.join(', '))

      // 3. Reemplazo de presupuesto y BOM de la obra (nunca despachos)
      const d1 = await supabase.from('obra_bom_elementos').delete().eq('obra_id', obraId)
      if (d1.error) throw d1.error
      const d2 = await supabase.from('obra_presupuesto_materiales').delete().eq('obra_id', obraId)
      if (d2.error) throw d2.error

      const rowsP = filasP.map(r => ({
        obra_id: obraId,
        material_id: idPorCod[r.codigo_material],
        consumo_contrato: num(r.consumo_contrato),
        margen: num(r.margen),
        cantidad_presupuesto: num(r.cantidad_presupuesto),
        costo_unitario: num(r.costo_unitario),
      }))
      for (const lote of trozos(rowsP)) {
        const { error } = await supabase.from('obra_presupuesto_materiales').insert(lote)
        if (error) throw error
      }

      const rowsB = filasB.map(r => ({
        obra_id: obraId,
        item: r.item,
        elemento: r.elemento,
        cantidad_contrato: num(r.cantidad_contrato),
        material_id: idPorCod[r.codigo_material],
        consumo_por_unidad: num(r.consumo_por_unidad),
        consumo_total: num(r.consumo_total),
        nota: r.nota || null,
      }))
      for (const lote of trozos(rowsB)) {
        const { error } = await supabase.from('obra_bom_elementos').insert(lote)
        if (error) throw error
      }

      toast?.(`Cargado: ${rowsP.length} materiales, ${rowsB.length} líneas de BOM`, 'ok')
      setArchPres(null); setArchBom(null)
      await cargar(obraId)
    } catch (e) {
      toast?.('Error al importar: ' + (e.message || e), 'err')
    } finally {
      setImportando(false)
    }
  }

  const obraSel = obras.find(o => o.id === obraId)

  return (
    <div>
      <SectionHeader title="Costos por obra">
        <div style={{ minWidth: 260 }}>
          <Sel label="Obra" value={obraId} onChange={e => setObraId(e.target.value)}>
            {obras.map(o => <option key={o.id} value={o.id}>{o.nombre}</option>)}
          </Sel>
        </div>
      </SectionHeader>

      <div style={{ display: 'flex', gap: 8, marginBottom: 14 }}>
        {[['presupuesto', 'Presupuesto'], ['bom', 'BOM por elemento'], ['mapeo', 'Mapeo contrato'], ['balance', 'Balance']].map(([k, l]) => (
          <button key={k} onClick={() => setTab(k)} style={{
            padding: '8px 14px', borderRadius: 8, cursor: 'pointer', fontWeight: 600, fontSize: 13,
            border: `1px solid ${tab === k ? C.or : C.g3}`,
            background: tab === k ? C.orL : C.wh, color: tab === k ? C.orD : C.g7,
          }}>{l}</button>
        ))}
      </div>

      {editable && (
        <div style={{ ...card, marginBottom: 14, display: 'flex', flexWrap: 'wrap', gap: 10, alignItems: 'center' }}>
          <div style={{ fontSize: 13, color: C.g7, fontWeight: 600 }}>Importar CSV de {obraSel?.nombre || 'la obra'}:</div>
          <input type="file" accept=".csv" onChange={e => setArchPres(e.target.files[0] || null)} style={{ fontSize: 12 }} />
          <input type="file" accept=".csv" onChange={e => setArchBom(e.target.files[0] || null)} style={{ fontSize: 12 }} />
          <Btn onClick={importar} disabled={importando || !archPres || !archBom}>
            {importando ? 'Importando…' : 'Importar'}
          </Btn>
        </div>
      )}

      {cargando && <div style={{ color: C.g5, fontSize: 13, marginBottom: 10 }}>Cargando…</div>}

      {!cargando && pres.length === 0 && (
        <Empty icon="📦" title="Sin presupuesto cargado" desc="Importa presupuesto_materiales y bom_elementos de esta obra." />
      )}

      {!cargando && tab === 'presupuesto' && pres.length > 0 && (
        <div style={{ ...card, overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={thS}>Código</th><th style={thS}>Material</th><th style={thS}>Unidad</th>
                <th style={{ ...thS, textAlign: 'right' }}>Consumo</th>
                <th style={{ ...thS, textAlign: 'right' }}>Margen</th>
                <th style={{ ...thS, textAlign: 'right' }}>Pedido</th>
                <th style={{ ...thS, textAlign: 'right' }}>V. unitario</th>
                <th style={{ ...thS, textAlign: 'right' }}>V. total</th>
              </tr>
            </thead>
            <tbody>
              {grupos.map(([prov, filas]) => (
                <FilasProveedor key={prov} prov={prov} filas={filas} />
              ))}
              <tr>
                <td colSpan={7} style={{ ...tdS, textAlign: 'right', fontWeight: 700 }}>TOTAL PRESUPUESTO (IVA incl.)</td>
                <td style={{ ...tdS, textAlign: 'right', fontWeight: 700 }}>{fmt(totalPres)}</td>
              </tr>
            </tbody>
          </table>
        </div>
      )}

      {!cargando && tab === 'bom' && bom.length > 0 && (
        <div style={{ ...card, overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={thS}>Ítem</th><th style={thS}>Elemento</th>
                <th style={{ ...thS, textAlign: 'right' }}>Cant. contrato</th>
                <th style={thS}>Material</th>
                <th style={{ ...thS, textAlign: 'right' }}>Consumo / und</th>
                <th style={{ ...thS, textAlign: 'right' }}>Consumo total</th>
                <th style={thS}>Nota</th>
              </tr>
            </thead>
            <tbody>
              {bom.map(b => (
                <tr key={b.id}>
                  <td style={tdS}>{b.item}</td>
                  <td style={tdS}>{b.elemento}</td>
                  <td style={{ ...tdS, textAlign: 'right' }}>{cant(b.cantidad_contrato)}</td>
                  <td style={tdS}>{b.materiales?.codigo} · {b.materiales?.nombre}</td>
                  <td style={{ ...tdS, textAlign: 'right' }}>{Number(b.consumo_por_unidad).toLocaleString('es-CO', { maximumFractionDigits: 4 })}</td>
                  <td style={{ ...tdS, textAlign: 'right' }}>{Number(b.consumo_total).toLocaleString('es-CO', { maximumFractionDigits: 2 })}</td>
                  <td style={{ ...tdS, color: C.g5 }}>{b.nota}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {!cargando && tab === 'mapeo' && bom.length === 0 && (
        <Empty icon="🔗" title="Sin BOM cargado" desc="Importa primero el BOM de esta obra para poder mapear los renglones del contrato." />
      )}

      {!cargando && tab === 'mapeo' && bom.length > 0 && (
        <div style={{ ...card, overflowX: 'auto' }}>
          <div style={{ fontSize: 13, color: C.g7, marginBottom: 10 }}>
            {itemsCont.filter(x => x.bom_item).length} de {itemsCont.length} renglones mapeados.
            Los que queden en "Sin mapear" no entran al balance de despachos.
          </div>
          {itemsCont.length === 0 ? (
            <Empty icon="📄" title="Sin renglones de contrato" desc="Esta obra no tiene contratos con ítems cargados." />
          ) : (
            <>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr>
                    <th style={thS}>Ref</th><th style={thS}>Descripción del contrato</th>
                    <th style={thS}>Unidad</th>
                    <th style={{ ...thS, textAlign: 'right' }}>Cant. contrato</th>
                    <th style={thS}>Ítem del BOM</th>
                  </tr>
                </thead>
                <tbody>
                  {[...itemsCont].sort((a, b) => String(a.descripcion).localeCompare(String(b.descripcion), 'es')).map(it => {
                    const valor = mapeoCambios[it.id] !== undefined ? mapeoCambios[it.id] : (it.bom_item || '')
                    return (
                      <tr key={it.id} style={mapeoCambios[it.id] !== undefined ? { background: C.orL } : undefined}>
                        <td style={tdS}>{it.ref}</td>
                        <td style={{ ...tdS, whiteSpace: 'normal' }}>{it.descripcion}</td>
                        <td style={tdS}>{it.unidad}</td>
                        <td style={{ ...tdS, textAlign: 'right' }}>{cant(it.cantidad)}</td>
                        <td style={tdS}>
                          <select value={valor} disabled={!editable}
                            onChange={e => setMapeoCambios(m => ({ ...m, [it.id]: e.target.value }))}
                            style={{ fontSize: 13, padding: '4px 6px', borderRadius: 6, border: `1px solid ${C.g3}`, minWidth: 260 }}>
                            <option value="">Sin mapear</option>
                            {opcionesBom.map(([codigo, elem]) => (
                              <option key={codigo} value={codigo}>{codigo} · {elem}</option>
                            ))}
                          </select>
                        </td>
                      </tr>
                    )
                  })}
                </tbody>
              </table>
              <div style={{ marginTop: 12, textAlign: 'right' }}>
                <Btn onClick={guardarMapeo} disabled={guardandoMapeo || !editable || Object.keys(mapeoCambios).length === 0}>
                  {guardandoMapeo ? 'Guardando…' : `Guardar mapeo (${Object.keys(mapeoCambios).length})`}
                </Btn>
              </div>
            </>
          )}
        </div>
      )}

      {!cargando && tab === 'balance' && pres.length > 0 && (
        <>
          <div style={{ ...card, marginBottom: 14 }}>
            <div style={{ fontSize: 13, color: C.g7, marginBottom: 8, fontWeight: 600 }}>Elementos: contratadas vs despachadas</div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr><th style={thS}>Ítem</th><th style={thS}>Elemento</th>
                  <th style={{ ...thS, textAlign: 'right' }}>Contratadas</th>
                  <th style={{ ...thS, textAlign: 'right' }}>Despachadas</th>
                  <th style={{ ...thS, textAlign: 'right' }}>Saldo</th></tr>
              </thead>
              <tbody>
                {elementos.map(e => {
                  const d = despachos.unidadesPorItem[e.item] || 0
                  return (
                    <tr key={e.item}>
                      <td style={tdS}>{e.item}</td><td style={tdS}>{e.elemento}</td>
                      <td style={{ ...tdS, textAlign: 'right' }}>{cant(e.contratadas)}</td>
                      <td style={{ ...tdS, textAlign: 'right' }}>{cant(d)}</td>
                      <td style={{ ...tdS, textAlign: 'right', color: e.contratadas - d < 0 ? C.rd : C.g7 }}>{cant(e.contratadas - d)}</td>
                    </tr>
                  )
                })}
              </tbody>
            </table>
            {despachos.sinMatch > 0 && (
              <div style={{ fontSize: 12, color: C.am, marginTop: 8 }}>
                Hay {cant(despachos.sinMatch)} unidades despachadas sin ítem de BOM que coincida (revisar bom_item del contrato).
              </div>
            )}
          </div>

          <div style={{ ...card, overflowX: 'auto' }}>
            <div style={{ fontSize: 13, color: C.g7, marginBottom: 8, fontWeight: 600 }}>Materiales: presupuestado vs despachado</div>
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr><th style={thS}>Código</th><th style={thS}>Material</th><th style={thS}>Unidad</th>
                  <th style={{ ...thS, textAlign: 'right' }}>Presupuesto</th>
                  <th style={{ ...thS, textAlign: 'right' }}>Despachado</th>
                  <th style={{ ...thS, textAlign: 'right' }}>Saldo</th>
                  <th style={{ ...thS, textAlign: 'right' }}>% consumido</th>
                  <th style={{ ...thS, textAlign: 'right' }}>Costo despachado</th></tr>
              </thead>
              <tbody>
                {balance.map(r => (
                  <tr key={r.codigo} style={{ background: r.pct >= 100 ? C.rdL : r.pct >= 90 ? C.amL : 'transparent' }}>
                    <td style={tdS}>{r.codigo}</td>
                    <td style={tdS}>{r.nombre}</td>
                    <td style={tdS}>{r.unidad}</td>
                    <td style={{ ...tdS, textAlign: 'right' }}>{cant(r.presupuesto)}</td>
                    <td style={{ ...tdS, textAlign: 'right' }}>{cant(r.despachado)}</td>
                    <td style={{ ...tdS, textAlign: 'right' }}>{cant(r.saldo)}</td>
                    <td style={{ ...tdS, textAlign: 'right' }}>{r.pct}%</td>
                    <td style={{ ...tdS, textAlign: 'right' }}>{fmt(r.costoDesp)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </div>
  )
}

function FilasProveedor({ prov, filas }) {
  const sub = filas.reduce((s, r) => s + Number(r.costo_total || 0), 0)
  return (
    <>
      <tr><td colSpan={8} style={{ ...tdS, background: C.g0, fontWeight: 700, color: C.g8 }}>{prov}</td></tr>
      {filas.map(r => (
        <tr key={r.id}>
          <td style={tdS}>{r.materiales?.codigo}</td>
          <td style={tdS}>{r.materiales?.nombre}</td>
          <td style={tdS}>{r.materiales?.unidad}</td>
          <td style={{ ...tdS, textAlign: 'right' }}>{Number(r.consumo_contrato).toLocaleString('es-CO', { maximumFractionDigits: 2 })}</td>
          <td style={{ ...tdS, textAlign: 'right' }}>{Number(r.margen).toFixed(2)}</td>
          <td style={{ ...tdS, textAlign: 'right' }}>{cant(r.cantidad_presupuesto)}</td>
          <td style={{ ...tdS, textAlign: 'right' }}>{fmt(r.costo_unitario)}</td>
          <td style={{ ...tdS, textAlign: 'right' }}>{fmt(r.costo_total)}</td>
        </tr>
      ))}
      <tr>
        <td colSpan={7} style={{ ...tdS, textAlign: 'right', color: C.g5 }}>Subtotal {prov}</td>
        <td style={{ ...tdS, textAlign: 'right', fontWeight: 600 }}>{fmt(sub)}</td>
      </tr>
    </>
  )
}
