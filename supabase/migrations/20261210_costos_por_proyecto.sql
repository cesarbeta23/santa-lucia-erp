-- Costos por obra pasa a ser por PROYECTO del ERP (proyectos.id es uuid).
-- Paso A (no destructivo): agregar proyecto_id y llenarlo desde la obra de cada fila.
alter table obra_presupuesto_materiales add column if not exists proyecto_id uuid references proyectos(id) on delete cascade;
alter table obra_bom_elementos add column if not exists proyecto_id uuid references proyectos(id) on delete cascade;
update obra_presupuesto_materiales p set proyecto_id = (select pr.id from proyectos pr where pr.obra_id = p.obra_id order by pr.id limit 1) where p.proyecto_id is null;
update obra_bom_elementos b set proyecto_id = (select pr.id from proyectos pr where pr.obra_id = b.obra_id order by pr.id limit 1) where b.proyecto_id is null;
-- Paso B (PENDIENTE, solo con aprobación tras revisar filas sin proyecto): borrar esas filas, poner NOT NULL, unique (proyecto_id, material_id) / (proyecto_id, item, elemento, material_id), y quitar obra_id.
