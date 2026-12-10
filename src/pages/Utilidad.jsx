import { useState, useEffect, useMemo } from 'react'
import * as XLSX from 'xlsx'
import { C, card, fmt, SectionHeader } from '../components/UI.jsx'
import { supabase } from '../lib/supabase.js'
import { parseCSV, leerArchivo } from './CostosObra.jsx'

// Lee una tabla completa (PostgREST devuelve máximo 1000 filas por llamada)
async function todas(tabla, sel) {
  const out = []
  for (let from = 0; ; from += 1000) {
    const { data, error } = await supabase.from(tabla).select(sel).range(from, from + 999)
    if (error) throw new Error(`${tabla}: ${error.message}`)
    out.push(...(data || []))
    if (!data || data.length < 1000) break
  }
  return out
}

const num = v => Number(v) || 0
const iso = d => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`
const primerDiaMes = () => { const d = new Date(); return iso(new Date(d.getFullYear(), d.getMonth(), 1)) }
const hoy = () => iso(new Date())
const pesos = n => fmt(Math.round(n))
const pct = (u, i) => (i > 0 ? Math.round((u / i) * 1000) / 10 : 0)

// Cálculo puro: a partir de las tablas crudas y el periodo (fechas de remisión, 'YYYY-MM-DD')
// Ingreso = precio de contrato × despachado. Costo material = despachado × Σ(consumo × costo unitario).
// MO suministro = despachado × mo_unitario del ítem BOM. Instalación: ítem de instalación se cruza
// por ref con el ítem de suministro del mismo proyecto; se mide contra lo despachado de ese ítem.
function calcular(d, desde, hasta) {
  const fechaRem = new Map(d.remisiones.map(r => [r.id, r.fecha]))
  const desp = {}
  for (const x of d.itemsRem) {
    const f = fechaRem.get(x.remision_id)
    if (!f) continue
    if (desde && f < desde) continue
    if (hasta && f > hasta) continue
    desp[x.item_contrato_id] = (desp[x.item_contrato_id] || 0) + num(x.cantidad)
  }
  const contPorId = new Map(d.contratos.map(c => [c.id, c]))
  const costoInstPorItem = {}
  for (const s of d.subs) {
    if (s.activo === false) continue
    costoInstPorItem[s.item_contrato_id] = (costoInstPorItem[s.item_contrato_id] || 0) + num(s.valor_instalador) + num(s.valor_detallado)
  }

  return d.proyectos.map(p => {
    const itemsP = d.items.filter(i => contPorId.get(i.contrato_id)?.proyecto_id === p.id)
    const sumin = itemsP.filter(i => contPorId.get(i.contrato_id).tipo === 'suministro')
    const inst = itemsP.filter(i => contPorId.get(i.contrato_id).tipo === 'instalacion')
    const pres = d.pres.filter(r => r.proyecto_id === p.id)
    const bom = d.bom.filter(r => r.proyecto_id === p.id)
    const mo = d.mo.filter(r => r.proyecto_id === p.id)

    const costoMatPorMaterial = Object.fromEntries(pres.map(r => [r.material_id, num(r.costo_unitario)]))
    const costoPorItemBom = {}
    for (const b of bom) costoPorItemBom[b.item] = (costoPorItemBom[b.item] || 0) + num(b.consumo_por_unidad) * (costoMatPorMaterial[b.material_id] || 0)
    const moPorItemBom = Object.fromEntries(mo.map(m => [m.item, num(m.mo_unitario)]))

    let ingSum = 0, costMat = 0, moSum = 0, sinBom = 0
    for (const it of sumin) {
      const q = desp[it.id] || 0
      if (!q) continue
      ingSum += q * num(it.vr_unitario)
      if (it.bom_item) {
        costMat += q * (costoPorItemBom[it.bom_item] || 0)
        moSum += q * (moPorItemBom[it.bom_item] || 0)
      } else sinBom++
    }

    const suminPorRef = Object.fromEntries(sumin.map(i => [i.ref, i]))
    let ingInst = 0, costInst = 0, sinCruce = 0
    for (const it of inst) {
      const s = suminPorRef[it.ref]
      if (!s) { sinCruce++; continue }
      const q = desp[s.id] || 0
      ingInst += q * num(it.vr_unitario)
      costInst += q * (costoInstPorItem[it.id] || 0)
    }

    return {
      id: p.id,
      nombre: p.nombre,
      apu: pres.length > 0 && bom.length > 0,
      mo: mo.length > 0,
      ingSum, ingInst, costMat, moSum, costInst,
      sinBom, sinCruce,
    }
  })
}

export default function Utilidad({ toast, puedeEditar }) {
  const [datos, setDatos] = useState(null)
  const [moDisponible, setMoDisponible] = useState(true)
  const [cargando, setCargando] = useState(false)
  const [desde, setDesde] = useState(primerDiaMes())
  const [hasta, setHasta] = useState(hoy())
  const [proyMo, setProyMo] = useState('')
  const [archMo, setArchMo] = useState(null)
  const [importando, setImportando] = useState(false)
  const editable = puedeEditar ? puedeEditar('utilidad') : true

  async function cargar() {
    setCargando(true)
    try {
      const [proyectos, contratos, items, remisiones, itemsRem, pres, bom, subs] = await Promise.all([
        todas('proyectos', 'id,nombre'),
        todas('contratos', 'id,proyecto_id,tipo'),
        todas('items_contrato', 'id,contrato_id,ref,vr_unitario,bom_item'),
        todas('remisiones', 'id,fecha'),
        todas('items_remision', 'remision_id,item_contrato_id,cantidad'),
        todas('obra_presupuesto_materiales', 'proyecto_id,material_id,costo_unitario'),
        todas('obra_bom_elementos', 'proyecto_id,item,material_id,consumo_por_unidad'),
        todas('subitems_instalacion', 'item_contrato_id,valor_instalador,valor_detallado,activo'),
      ])
      // La tabla de MO puede no existir aún (migración pendiente): en ese caso se calcula con MO = 0
      let mo = []
      try { mo = await todas('obra_mo_suministro', 'proyecto_id,item,mo_unitario'); setMoDisponible(true) }
      catch { setMoDisponible(false) }
      setDatos({ proyectos, contratos, items, remisiones, itemsRem, pres, bom, subs, mo })
    } catch (e) {
      toast?.('Error cargando utilidad: ' + e.message, 'err')
    }
    setCargando(false)
  }

  useEffect(() => { cargar() }, [])

  const filas = useMemo(() => (datos ? calcular(datos, desde, hasta) : []), [datos, desde, hasta])

  const tot = filas.reduce((a, f) => ({
    ingSum: a.ingSum + f.ingSum, ingInst: a.ingInst + f.ingInst, costMat: a.costMat + f.costMat,
    moSum: a.moSum + f.moSum, costInst: a.costInst + f.costInst,
  }), { ingSum: 0, ingInst: 0, costMat: 0, moSum: 0, costInst: 0 })
  const ingTotal = tot.ingSum + tot.ingInst
  const costTotal = tot.costMat + tot.moSum + tot.costInst
  const utilTotal = ingTotal - costTotal
  const apuN = filas.filter(f => f.apu).length
  const moN = filas.filter(f => f.mo).length
  const periodoTxt = desde || hasta ? `${desde || 'inicio'} a ${hasta || 'hoy'}` : 'Todo el histórico'

  async function importarMo() {
    if (!proyMo || !archMo) return toast?.('Elige la obra y el CSV de MO', 'err')
    const yaTiene = datos?.mo.some(m => m.proyecto_id === proyMo)
    if (yaTiene && !window.confirm('Esto reemplaza la MO de esta obra. ¿Seguimos?')) return
    setImportando(true)
    try {
      const filas = parseCSV(await leerArchivo(archMo))
      const rows = filas
        .map(r => ({ proyecto_id: proyMo, item: String(r.item || '').trim(), mo_unitario: parseFloat(String(r.mo_unitario || 0).replace(',', '.')) || 0 }))
        .filter(r => r.item)
      const { error: e1 } = await supabase.from('obra_mo_suministro').delete().eq('proyecto_id', proyMo)
      if (e1) throw e1
      for (let i = 0; i < rows.length; i += 200) {
        const { error } = await supabase.from('obra_mo_suministro').insert(rows.slice(i, i + 200))
        if (error) throw error
      }
      toast?.(`MO cargada: ${rows.length} ítems`)
      setArchMo(null)
      await cargar()
    } catch (e) {
      toast?.('Error al importar MO: ' + e.message, 'err')
    }
    setImportando(false)
  }

  function exportar() {
    const wb = XLSX.utils.book_new()
    const header = ['Proyecto', 'APU', 'MO cargada', 'Ingreso suministro', 'Ingreso instalación', 'Costo material',
      'MO suministro', 'Costo instalación', 'Ingreso total', 'Costos total', 'Utilidad', 'Margen']
    const aoa = [[`Utilidad estimada — periodo ${periodoTxt}`], [], header]
    filas.forEach(f => aoa.push([f.nombre, f.apu ? 'Cargado' : 'Sin cargar', f.mo ? 'Sí' : 'No',
      Math.round(f.ingSum), Math.round(f.ingInst), Math.round(f.costMat), Math.round(f.moSum), Math.round(f.costInst)]))
    const first = 4, last = 3 + filas.length, totRow = last + 1
    aoa.push(['TOTAL', `${apuN} de ${filas.length}`, `${moN} de ${filas.length}`, null, null, null, null, null])
    const ws = XLSX.utils.aoa_to_sheet(aoa)
    for (let r = first; r <= totRow; r++) {
      const esTot = r === totRow
      if (esTot) for (const c of ['D', 'E', 'F', 'G', 'H']) ws[`${c}${r}`] = { t: 'n', f: `SUM(${c}${first}:${c}${last})` }
      ws[`I${r}`] = { t: 'n', f: `D${r}+E${r}` }
      ws[`J${r}`] = { t: 'n', f: `F${r}+G${r}+H${r}` }
      ws[`K${r}`] = { t: 'n', f: `I${r}-J${r}` }
      ws[`L${r}`] = { t: 'n', f: `IF(I${r}=0,0,K${r}/I${r})` }
    }
    ws['!cols'] = [{ wch: 30 }, { wch: 12 }, { wch: 12 }, ...Array(9).fill({ wch: 18 })]
    XLSX.utils.book_append_sheet(wb, ws, 'Por proyecto')

    const res = XLSX.utils.aoa_to_sheet([
      ['Balance general estimado — Santa Lucía'],
      ['Periodo', periodoTxt],
      ['Obras con APU cargado', `${apuN} de ${filas.length}`],
      [],
      ['Concepto', 'Valor'],
      ['Ingreso total (despachado × precio)', null],
      ['Costo material', null],
      ['MO suministro', null],
      ['Costo instalación (desglose, sobre lo despachado)', null],
      ['Costos total', null],
      ['Utilidad estimada', null],
      ['Margen', null],
      [],
      ['Es un estimado. Obras sin APU cargado no entran con costos.'],
    ])
    const P = "'Por proyecto'!"
    res['B6'] = { t: 'n', f: `${P}I${totRow}` }
    res['B7'] = { t: 'n', f: `${P}F${totRow}` }
    res['B8'] = { t: 'n', f: `${P}G${totRow}` }
    res['B9'] = { t: 'n', f: `${P}H${totRow}` }
    res['B10'] = { t: 'n', f: 'B7+B8+B9' }
    res['B11'] = { t: 'n', f: 'B6-B10' }
    res['B12'] = { t: 'n', f: 'IF(B6=0,0,B11/B6)' }
    res['!cols'] = [{ wch: 48 }, { wch: 22 }]
    XLSX.utils.book_append_sheet(wb, res, 'Total empresa')

    XLSX.writeFile(wb, `utilidad_${desde || 'inicio'}_${hasta || 'hoy'}.xlsx`)
  }

  const thS = { padding: '8px 10px', background: C.g1, textAlign: 'right', fontSize: 12, color: C.g7, borderBottom: `1px solid ${C.g2}` }
  const tdS = { padding: '7px 10px', borderBottom: `1px solid ${C.g2}`, fontSize: 13, textAlign: 'right', whiteSpace: 'nowrap' }
  const inputS = { padding: '6px 8px', border: `1px solid ${C.g2}`, borderRadius: 6, fontSize: 13 }

  return (
    <div>
      <SectionHeader title="Utilidad estimada" />

      <div style={{ ...card, display: 'flex', gap: 16, flexWrap: 'wrap', alignItems: 'end', marginBottom: 12 }}>
        <label style={{ fontSize: 12, color: C.g7 }}>Desde
          <br /><input type="date" value={desde} onChange={e => setDesde(e.target.value)} style={inputS} />
        </label>
        <label style={{ fontSize: 12, color: C.g7 }}>Hasta
          <br /><input type="date" value={hasta} onChange={e => setHasta(e.target.value)} style={inputS} />
        </label>
        <button onClick={() => { setDesde(''); setHasta('') }} style={{ ...inputS, cursor: 'pointer' }}>Todo el histórico</button>
        <button onClick={exportar} disabled={!filas.length} style={{ ...inputS, cursor: 'pointer', fontWeight: 600 }}>Exportar Excel</button>
        <div style={{ marginLeft: 'auto', fontSize: 13, color: C.g7 }}>
          APU cargado: <b>{apuN} de {filas.length}</b> · MO cargada: <b>{moN} de {filas.length}</b>
        </div>
      </div>

      {!moDisponible && (
        <div style={{ ...card, marginBottom: 12, color: '#b45309', fontSize: 13 }}>
          Falta correr la migración <code>20261210_obra_mo_suministro.sql</code> en Supabase. Mientras tanto la MO de suministro sale en 0.
        </div>
      )}

      <div style={{ ...card, overflowX: 'auto', padding: 0 }}>
        {cargando && <div style={{ padding: 16, fontSize: 13 }}>Cargando…</div>}
        {!cargando && (
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={{ ...thS, textAlign: 'left' }}>Proyecto</th>
                <th style={{ ...thS, textAlign: 'center' }}>APU</th>
                <th style={{ ...thS, textAlign: 'center' }}>MO</th>
                <th style={thS}>Ingreso suministro</th>
                <th style={thS}>Ingreso instalación</th>
                <th style={thS}>Costo material</th>
                <th style={thS}>MO suministro</th>
                <th style={thS}>Costo instalación</th>
                <th style={thS}>Utilidad</th>
                <th style={thS}>Margen</th>
                <th style={{ ...thS, textAlign: 'left' }}>Alertas</th>
              </tr>
            </thead>
            <tbody>
              {filas.map(f => {
                const ing = f.ingSum + f.ingInst
                const cost = f.costMat + f.moSum + f.costInst
                const util = ing - cost
                return (
                  <tr key={f.id}>
                    <td style={{ ...tdS, textAlign: 'left', fontWeight: 600 }}>{f.nombre}</td>
                    <td style={{ ...tdS, textAlign: 'center', color: f.apu ? C.g7 : '#b45309' }}>{f.apu ? 'Cargado' : 'Sin cargar'}</td>
                    <td style={{ ...tdS, textAlign: 'center' }}>{f.mo ? 'Sí' : 'No'}</td>
                    <td style={tdS}>{pesos(f.ingSum)}</td>
                    <td style={tdS}>{pesos(f.ingInst)}</td>
                    <td style={tdS}>{pesos(f.costMat)}</td>
                    <td style={tdS}>{pesos(f.moSum)}</td>
                    <td style={tdS}>{pesos(f.costInst)}</td>
                    <td style={{ ...tdS, color: util < 0 ? '#b91c1c' : C.g9 }}>{pesos(util)}</td>
                    <td style={tdS}>{pct(util, ing)}%</td>
                    <td style={{ ...tdS, textAlign: 'left', color: '#b45309', fontSize: 12 }}>
                      {f.sinBom > 0 && `${f.sinBom} ítem(s) sin BOM `}
                      {f.sinCruce > 0 && `${f.sinCruce} instalación sin cruce`}
                    </td>
                  </tr>
                )
              })}
              <tr style={{ fontWeight: 700 }}>
                <td style={{ ...tdS, textAlign: 'left' }}>TOTAL</td>
                <td style={tdS} /><td style={tdS} />
                <td style={tdS}>{pesos(tot.ingSum)}</td>
                <td style={tdS}>{pesos(tot.ingInst)}</td>
                <td style={tdS}>{pesos(tot.costMat)}</td>
                <td style={tdS}>{pesos(tot.moSum)}</td>
                <td style={tdS}>{pesos(tot.costInst)}</td>
                <td style={tdS}>{pesos(utilTotal)}</td>
                <td style={tdS}>{pct(utilTotal, ingTotal)}%</td>
                <td style={tdS} />
              </tr>
            </tbody>
          </table>
        )}
      </div>

      {editable && (
        <div style={{ ...card, marginTop: 16 }}>
          <div style={{ fontWeight: 600, marginBottom: 8, fontSize: 14 }}>Cargar MO de suministro (APU)</div>
          <div style={{ fontSize: 12, color: C.g7, marginBottom: 10 }}>
            CSV con columnas <code>obra;item;mo_unitario</code>. <code>item</code> es el código del BOM (ej. P1, CL-1). Reemplaza la MO de la obra elegida.
          </div>
          <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', alignItems: 'center' }}>
            <select value={proyMo} onChange={e => setProyMo(e.target.value)} style={inputS}>
              <option value="">— Obra —</option>
              {(datos?.proyectos || []).map(p => <option key={p.id} value={p.id}>{p.nombre}</option>)}
            </select>
            <input type="file" accept=".csv" onChange={e => setArchMo(e.target.files[0] || null)} />
            <button onClick={importarMo} disabled={importando || !moDisponible} style={{ ...inputS, cursor: 'pointer', fontWeight: 600 }}>
              {importando ? 'Importando…' : 'Importar MO'}
            </button>
          </div>
        </div>
      )}
    </div>
  )
}
