-- Solo lectura. Ejecutar en Supabase SQL Editor.
-- Los resultados son candidatos para revisión manual. No se modifican filas.
select id, title, description, scheduled_at, status
from family_assistant.reminders
where concat_ws(' ', title, description) ~* '(cumple|birthday|nacimiento)'
order by scheduled_at;

select id, subject_member_id, content, active
from family_assistant.memories
where content ~* '(cumple|birthday|nacimiento)'
order by id;

-- Antes de retirar registros antiguos, comprobar la fecha en Google Contacts.
-- Revisar también las notificaciones pendientes asociadas a esos recordatorios.
