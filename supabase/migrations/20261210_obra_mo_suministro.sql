-- Utilidad: mano de obra de suministro por ítem (BOM) y por proyecto, tomada del APU.
-- Aditiva: no modifica obras, proyectos, contratos ni remisiones.
create table if not exists obra_mo_suministro (
  proyecto_id  uuid not null references proyectos(id) on delete cascade,
  item         text not null,              -- mismo código que obra_bom_elementos.item
  mo_unitario  numeric(14,2) not null default 0,
  primary key (proyecto_id, item)
);

alter table obra_mo_suministro enable row level security;
create policy logueados on obra_mo_suministro for all to authenticated using (true) with check (true);
