-- Costos por obra pasa a ser por PROYECTO del ERP (no por la tabla obras, que comparte Gestión de Obras).
-- PENDIENTE de aplicar. Antes: verificar que proyectos.id sea text (si es uuid, cambiar el tipo de proyecto_id).
-- Paso 1 (DESTRUCTIVO, solo con aprobación): borrar lo cargado sobre obras.
delete from obra_bom_elementos;
delete from obra_presupuesto_materiales;

-- Paso 2: ligar a proyecto
alter table obra_presupuesto_materiales drop column obra_id cascade;
alter table obra_presupuesto_materiales add column proyecto_id text not null references proyectos(id) on delete cascade;
alter table obra_presupuesto_materiales add constraint obra_presupuesto_materiales_proy_mat_key unique (proyecto_id, material_id);

alter table obra_bom_elementos drop column obra_id cascade;
alter table obra_bom_elementos add column proyecto_id text not null references proyectos(id) on delete cascade;
alter table obra_bom_elementos add constraint obra_bom_elementos_proy_key unique (proyecto_id, item, elemento, material_id);
