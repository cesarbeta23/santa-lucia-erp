-- Costos por obra: catálogo de materiales, presupuesto de materiales por obra y BOM por elemento.
-- Aditiva: no modifica obras, elementos, remisiones ni items_remision.
-- obra_id es text porque obras.id es text (ej. o1790179359993).

create table if not exists materiales (
  id uuid primary key default gen_random_uuid(),
  codigo text unique not null,
  nombre text not null,
  unidad text not null,
  proveedor text
);

create table if not exists obra_presupuesto_materiales (
  id uuid primary key default gen_random_uuid(),
  obra_id text not null references obras(id) on delete cascade,
  material_id uuid not null references materiales(id),
  consumo_contrato numeric not null,
  margen numeric not null default 0,
  cantidad_presupuesto numeric not null,
  costo_unitario numeric not null,
  costo_total numeric generated always as (cantidad_presupuesto * costo_unitario) stored,
  unique (obra_id, material_id)
);

create table if not exists obra_bom_elementos (
  id uuid primary key default gen_random_uuid(),
  obra_id text not null references obras(id) on delete cascade,
  item text not null,
  elemento text not null,
  cantidad_contrato numeric not null,
  material_id uuid not null references materiales(id),
  consumo_por_unidad numeric not null,
  consumo_total numeric,
  nota text,
  unique (obra_id, item, elemento, material_id)
);

-- RLS igual que las tablas existentes (política "logueados")
alter table materiales enable row level security;
alter table obra_presupuesto_materiales enable row level security;
alter table obra_bom_elementos enable row level security;

create policy logueados on materiales for all to authenticated using (true) with check (true);
create policy logueados on obra_presupuesto_materiales for all to authenticated using (true) with check (true);
create policy logueados on obra_bom_elementos for all to authenticated using (true) with check (true);
