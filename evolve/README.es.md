[English](README.md) · Español

# Evolve

Un bucle de automejora para agentes de OpenCode Rune, al estilo de Hermes Agent: memoria persistente y skills
procedimentales que el agente propone a partir de su propia experiencia. Las instalaciones nuevas preguntan antes de
guardar. Las preferencias de aprobación explícitas que ya existían se conservan.
Requiere el contrato de plugins de OpenCode Rune 1.22 o superior.

> **Antes de revisar una sesión**
> El proveedor del revisor recibe la conversación completa. Si fallan los modelos elegidos, Evolve puede probar modelos gratuitos de otros proveedores y finalmente el de tu sesión, que puede generar cargos. Elige **Modelo de la sesión** para usar solo ese modelo. La revisión automática está desactivada por defecto. [Privacidad](PRIVACY.md)

## Cómo funciona

1. Ejecuta **Evolve: revisar sesión actual** desde la paleta de comandos (o activa la revisión automática en
   Ajustes › Evolve: una sesión se revisa cuando queda inactiva tras 15 o más llamadas de herramienta, o cuando dices
   una regla o corriges al agente).
2. Evolve bifurca la sesión en un revisor archivado y le envía un prompt autocontenido: sin herramientas, sin skills,
   sin lectura de archivos. El revisor responde un único bloque JSON con hechos que dijo el usuario (cada uno con una
   cita literal tuya) y como máximo un skill `evo-*` para crear o mejorar.
3. La respuesta se valida (secretos, formatos, disparador, secciones, tamaños, evidencia que de verdad dijiste tú).
   Todo lo inválido se descarta en silencio.
4. La píldora del compositor, el chip del birrete de la cabecera y el panel lateral (Ctrl+Alt+E) muestran las
   propuestas pendientes. **Aprobar** escribe:
   - el skill en `<configuración de OpenCode>/skills/<id>/SKILL.md` (solo ids `evo-*`; un skill que Evolve no creó
     nunca se sobrescribe; la versión anterior se conserva en el Store para poder revertir);
   - los hechos en un bloque gestionado `<!-- evolve:memory -->` del `AGENTS.md` global (unos 2200 caracteres, el
     resto del archivo intacto, con una copia de seguridad al lado).
   Si una carpeta no se puede resolver con seguridad, el elemento se queda en el Store de Evolve y el popover lo
   indica.

**Franja del compositor y menús.** Mientras la sesión tiene propuestas pendientes (o una revisión suya está en marcha),
una franja compacta encima del compositor muestra el número de propuestas con **Revisar** (abre el panel de Evolve) y
**Descartar** (elimina las propuestas pendientes de esta sesión con el mismo registro de rechazo que el popover).
Su interruptor en Ajustes › Evolve › Funciones («Franja composer», activado por defecto) la oculta.
**Evolve: revisar esta sesión** está también en el menú + del compositor (usa la sesión de la ruta actual) y en el menú
contextual de cada fila de sesión (revisa esa sesión sin cambiar a ella). El fork revisor se marca como propiedad de
Evolve y queda oculto en la lista lateral con la insignia «evolve» mientras se ejecuta; esa marca se limpia antes de
archivarlo.

**Primero, las lecciones de los errores.** El revisor busca llamadas de herramienta que fallaron o se atascaron y se
resolvieron más tarde en la sesión, y guarda lo que falla y lo que funciona en su lugar (hay que citar tanto el
fallo como un resultado correcto posterior). Van al bloque gestionado de AGENTS.md como líneas "Pitfall", para que el
agente vaya directo a la solución la próxima vez.

**Memorias por proyecto.** El revisor marca cada lección y memoria como `project` (cualquier ruta, puerto, comando,
script, API o convención de este repositorio, aunque se haya aprendido en esta máquina) o `global` (solo lo que
valdría también en un repositorio ajeno: tu idioma, estilo de escritura y preferencias, esta máquina, su shell y sus
herramientas). Las de proyecto van a un bloque gestionado de `<raíz del proyecto>/AGENTS.md`, que OpenCode lee solo
en ese proyecto; las globales, al `AGENTS.md` global. La raíz del proyecto es la carpeta más cercana hacia arriba con
un `.git` (si no, la carpeta de la sesión); tu carpeta personal, la raíz de una unidad y las sesiones en un servidor
remoto no tienen destino de proyecto. Al revisor se le pide que omita ahí los hechos que solo valen para un proyecto,
y un elemento `project` sin destino se descarta, nunca se guarda como global. Antes de aprobar, la etiqueta junto a
cada elemento ("Proyecto: nombre" / "Todos los proyectos") lo cambia. Evolve nunca crea un `AGENTS.md` en un
proyecto que guarda sus instrucciones en `CLAUDE.md` o `CONTEXT.md` (OpenCode dejaría de leerlas), y no se deja
ningún archivo de copia de seguridad en el repositorio. Ese `AGENTS.md` forma parte del repositorio: súbelo o déjalo
fuera como prefieras. Ajustes › Evolve › Memorias por proyecto muestra cuántas hay guardadas y dónde.

**Skills solo para trabajo repetido.** Un skill nuevo necesita un id de patrón para su tipo de tarea y solo se ofrece
cuando el mismo patrón aparece en una segunda sesión; las tareas de un solo día nunca se convierten en skills.
Ajustes › Evolve › Mantenimiento de skills lista los skills de Evolve con su último uso (seguido desde la
herramienta skill de OpenCode). Uno sin usar durante 30 días se puede desactivar (se renombra su SKILL.md, no se
borra nada, Activar lo devuelve) o conservar.

**Todo se ajusta en Ajustes › Evolve.** Arriba, una cuadrícula de interruptores de **Funciones** activa o desactiva
cada parte: revisión automática, memorias, lecciones (aprender de los errores), skills, memorias por proyecto
(desactivado: solo se piden reglas generales), refuerzo de reglas repetidas, la guarda de rechazados recientemente,
avisos de pérdida (memorias que no caben, cola llena), mantenimiento de skills, el chip de la cabecera, la píldora del compositor, la franja del compositor y el menú lateral. Todas empiezan activadas salvo la
revisión automática. Desactivar una solo detiene nuevas propuestas, avisos o paneles; no se borra nada de lo
guardado. Debajo: cuántas llamadas de herramienta disparan una revisión automática (5–40, por defecto 15); el modo de
aprobación; el tamaño del bloque de memorias (1200/2200/4000 caracteres); las sesiones antes de un skill nuevo (1–4,
por defecto 2); los días antes de que un skill cuente como sin usar (14/30/60/90, por defecto 30); y un
restablecimiento de valores por defecto que conserva todo lo aprendido.

**Lo que cuesta una revisión.** El fork revisor correría, si no, en el modelo de la propia sesión, que puede ser un
plan de pago como OpenCode Go. Ajustes › Evolve › **Modelo de análisis** elige el modelo en el que corre (los
gratuitos salen primero), con **Reserva 1–2** detrás. Si un modelo elegido desaparece del catálogo o el servidor lo
rechaza, Evolve prueba el siguiente, luego cualquier modelo gratuito del catálogo y, solo como último recurso, el
modelo de la propia sesión. El panel indica cuando la revisión recurrió a una
alternativa o corrió en el modelo de la sesión. Elegir **Modelo de la sesión** lo usa a propósito. Las revisiones
automáticas también llevan freno: tras la primera revisión automática de una sesión, la siguiente necesita al menos
50 llamadas de herramienta más. Las revisiones manuales siempre se ejecutan.

Ajustes › Evolve › Aprobación tiene tres modos: **Preguntar siempre** (por defecto), **Memorias solas, skills
preguntan** y **Todo automático** (como Hermes Agent). Lo que se guarda por su cuenta aparece en **Aprendido** dentro
del chip, con un botón **Deshacer** que devuelve lo que había antes (o borra un skill que Evolve creó).

El revisor sigue las reglas de Hermes Agent y es conservador: una memoria necesita una cita donde el usuario declare
una regla permanente ("siempre", "nunca", "a partir de ahora", "la próxima vez", "recuerda", "prefiero"), nunca una
petición puntual ni una deducción por tono o tema; lo ya conocido no se vuelve a proponer, salvo una memoria que
repites con tus propias palabras, que se refuerza: se guarda al instante incluso en modo Preguntar (con Deshacer), se
mueve de nuevo al principio del bloque de AGENTS.md y se cuenta; los nombres de skill que solo valen para una tarea
(fix-, debug-, números de PR o issue) se rechazan. Evolve no necesita gptui.

**Lo que rechazas se queda rechazado.** Descartar una propuesta, o deshacer una memoria o lección nueva, se recuerda
durante 30 días (solo su tipo, tema, texto o patrón del skill y una descripción corta; nunca tus citas ni el cuerpo
de un skill). Al revisor se le dice que no lo proponga otra vez, y Evolve descarta una memoria o lección con el mismo
texto en el mismo destino; un skill nuevo se rechaza una vez que su patrón se descartó dos veces. Una regla que
repites con tus propias palabras se sigue reforzando. Ajustes › Evolve › Rechazado hace poco muestra cuántos hay;
**Olvidar rechazos** vacía esa lista y nada más.

## Revisar una propuesta

Abre Ver detalles para ver el skill completo, las palabras del propio usuario o el resultado observado de la
herramienta. Comprueba que el resultado demuestre de verdad la corrección propuesta. Evolve verifica las citas y su
orden, pero no puede probar la causalidad. Solo se comprueban los últimos 100 mensajes. Una sesión larga o un formato
de herramienta no reconocido pueden dejar sin verificar una corrección real. Un parche necesita una carga correcta del
skill existente y un resultado posterior. Las ediciones de SKILL.md hechas fuera de Evolve bloquean el reemplazo, la
desactivación y la eliminación. Para resolver un conflicto, conserva tus ediciones y descarta la sugerencia obsoleta.
Deshacer funciona de la más nueva a la más antigua para cada tema y skill.

El umbral de repetición cuenta sesiones distintas. Un patrón caduca tras 60 días de inactividad. Los patrones nuevos
conservan una descripción en lugar del borrador completo. Una revisión manual con solo un patrón en espera informa de
su progreso.

## Evaluación

Ejecuta `node --test test/*.test.js` desde esta carpeta. Los tests de archivos usan una carpeta personal temporal. En
Windows, puedes definir opcionalmente `EVOLVE_TEST_SH` con el sh.exe de Git Bash para ejercitar también el escritor
POSIX.

Antes de fiarte de un skill generado, compara la misma tarea con y sin él en sesiones limpias. Prueba una petición
directa, una paráfrasis y una tarea parecida que debería omitirlo. Anota si se activó, si el resultado pasa una
comprobación independiente y los pasos innecesarios. Desactiva un skill que añade trabajo sin mejorar los resultados.

El enfoque de evaluación se apoya en [las evaluaciones de skills de OpenAI](https://developers.openai.com/blog/eval-skills),
[la guía de autoría de Claude](https://platform.claude.com/docs/en/agents-and-tools/agent-skills/best-practices)
y [los skills de Hermes](https://hermesagent.com/docs/user-guide/features/skills).
[SkillsBench](https://arxiv.org/abs/2602.12670) y [Evaluating AGENTS.md](https://arxiv.org/abs/2602.11988)
motivan revisar las instrucciones generadas y mantener corto el contexto que se carga siempre.

## Archivos

- `model.js` — lógica pura (análisis, validación, renderizado, estado); probada con node.
- `files.js` — los escritores protegidos de PowerShell / sh, con el contenido en base64 por stdin.
- `init.js` — revisiones, eventos, chip, popover y ajustes.
