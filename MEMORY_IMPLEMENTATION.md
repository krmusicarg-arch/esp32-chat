# Memoria de Robertito

## Despliegue

Aplicar primero `database/migrations/20261217_memory_scope.sql` en la base que ya contiene
`family_assistant.save_family_memory`. Después desplegar el backend actualizado.
El backend consulta las columnas nuevas y utiliza la nueva RPC.

La migración deja los recuerdos anteriores sin clasificar. No borra ni reclasifica
registros existentes. Los recuerdos sin alcance quedan fuera de la recuperación
conversacional hasta su revisión. Revisar contenido, sujeto y mensaje de origen
antes de asignar PERSONAL o FAMILY. No asignar FAMILY a todos los sujetos nulos.

## Funcionamiento

PERSONAL identifica un recuerdo de una persona. FAMILY identifica información
compartida. Un sujeto externo se representa mediante `subject_external_name`.
La autoría se conserva mediante el mensaje de origen y
`metadata.provided_by_member_id`.

La selección considera al interlocutor, nombres mencionados, vigencia y coincidencias
temáticas. Los nombres explícitos de otras personas permiten recuperar recuerdos
pertinentes. La selección utiliza coincidencias léxicas y grupos temáticos
limitados. La extracción consulta candidatos por separado y reutiliza la RPC
existente para guardar versiones.

## Límites

La clasificación depende de la extracción del modelo y requiere revisión cuando
la atribución es ambigua. La búsqueda semántica con embeddings, los resúmenes
incrementales y la reconciliación automática del historial anterior siguen
pendientes. No se ejecutó esta migración sobre una instancia remota.
