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
la atribución es ambigua. Los recuerdos sin evidencia suficiente se mantienen
sin clasificar. La reconciliación de contradicciones depende del modelo y de las
validaciones de la memoria temporal.

## Memoria semántica y resúmenes

Aplicar `database/migrations/20261218_semantic_memory.sql` después de la migración
de alcance y antes del backend actualizado. Los resúmenes incrementales se guardan
en metadata de la conversación y se incorporan junto a los ocho turnos recientes.

Para activar embeddings en Vercel configurar `MEMORY_SEMANTIC_ENABLED=true` y
disponer de `GEMINI_API_KEY`. Se usa `gemini-embedding-001`, 768 dimensiones,
con similitud coseno. Si Gemini falla, se conserva la búsqueda textual.
Las consultas y los recuerdos indexados se envían a Gemini y consumen cuota.

## Revisión de recuerdos antiguos

Desde la carpeta del backend, con las variables del proyecto en `.env` y las
migraciones aplicadas, ejecutar

```powershell
node --env-file=.env tools/memory_backfill.mjs plan memory-review.json
```

El archivo contiene datos familiares y propuestas. Revisar cada propuesta contra
el mensaje de origen. Corregir `proposal` cuando corresponda y cambiar
`approved` a `true` solo para las entradas verificadas. Las ambiguas quedan
pendientes. Guardar el archivo localmente.

```powershell
node --env-file=.env tools/memory_backfill.mjs apply memory-review.json
node --env-file=.env tools/memory_backfill.mjs index
```

`apply` actualiza únicamente entradas aprobadas que siguen sin alcance y cuyo
contenido coincide. `index` genera embeddings para recuerdos activos clasificados.
Ambos comandos requieren conexión a Supabase. La generación utiliza Gemini.
Los recuerdos sin origen comprobable requieren revisión manual.

## Relaciones familiares y memoria temporal

Aplicar `database/migrations/20261219_family_temporal_memory.sql` después de las
migraciones anteriores y antes de desplegar esta versión.

Los vínculos explícitos se guardan en `knowledge_relations` con su mensaje de
origen. Las consultas de parentesco recuperan los recuerdos de los integrantes
relacionados. Las relaciones terminadas se conservan con su historial.

Las correcciones conservan la versión anterior. Los cambios reales cierran la
vigencia del dato anterior y crean un sucesor. Los datos finalizados dejan de
aparecer en respuestas actuales y pueden recuperarse en preguntas históricas.

La migración requiere las funciones de las migraciones anteriores. La validación
SQL en una base real sigue pendiente hasta aplicarla. La selección y extracción
dependen de la interpretación del modelo cuando el mensaje es ambiguo.
