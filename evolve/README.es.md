# Evolve

[English](README.md)

Evolve hace que el agente de código de [OpenCode Rune](https://github.com/anomalyco/opencode) mejore en tu trabajo
con el tiempo, mejorando sus **skills** después de sesiones reales, como hace
[Hermes Agent](https://github.com/NousResearch/hermes-agent) en segundo plano. Cuando una sesión arregló un fallo,
recibió una corrección tuya o simplemente hizo mucho trabajo con herramientas, un revisor lee lo que pasó y
actualiza la biblioteca de skills de tu carpeta de skills de OpenCode: corrige la skill que se usó, apunta el error
y el arreglo que funcionó, o crea una skill para un tipo de tarea que se repite. La próxima vez, el agente carga esa
skill y empieza desde lo aprendido.

Cada cambio aparece en el panel lateral de Evolve con sus diferencias y un **Deshacer**. Una vez por semana un
**curador** mantiene la biblioteca como un conjunto de skills de clase general: fusiona las que se solapan en una
skill paraguas y archiva las que nadie usa.

## Cómo funciona

1. **Evolve observa los eventos de la sesión** (llamadas a herramientas, comandos que fallan, skills que cargó el
   agente con la herramienta `skill`, lo que escribiste).
2. **Cuando termina un turno**, solo revisa si hay evidencia de que la sesión enseñó algo:
   - corregiste al agente ("no, usa pnpm", "a partir de ahora…", "never…"), tras al menos 3 llamadas, o
   - un comando falló y la sesión encontró luego lo que funciona, tras al menos 5 llamadas.
   Las sesiones largas no se revisan por sí solas salvo que lo actives (tras 25, 40 o 60 llamadas). Una sesión se
   revisa como mucho una vez por hora, y solo corre una revisión a la vez. Visto en uso real: revisar cada 15
   llamadas hacía que el revisor añadiera algo en cada pasada, sobre todo notas de un solo proyecto.
3. **Bifurca la sesión** en una sesión aparte, archivada, que corre con el agente propio de Evolve. Evolve escribe
   ese agente en `<config>/agents/evolve.md` y solo puede **leer, listar, buscar por nombre (glob), editar y escribir
   dentro de la carpeta de skills**. La shell, grep, la web, los servidores MCP y los archivos del proyecto los
   deniega el propio OpenCode, no solo el prompt. La bifurcación usa el modelo de la sesión salvo que elijas otro; si
   el modelo elegido falla, la revisión se detiene: Evolve nunca cambia de modelo por su cuenta.
4. **El revisor actualiza las skills.** Además de la conversación recibe los fallos de la sesión como evidencia
   estructurada (qué llamada falló, la línea de error y las llamadas que lo arreglaron) y los cambios anteriores que
   deshiciste, para no repetirlos. Ambas cosas vienen de [SWO](https://arxiv.org/abs/2612.06334), donde la evidencia
   de fallos estructurada y el historial de intentos eran lo que más pesaba. No guardar nada es lo normal: un cambio debe servir en otra tarea, ser saber hacer y no un dato o una decisión de
   un proyecto (esos se nombran en el resumen como notas de proyecto y quedan para el `AGENTS.md` de ese proyecto o
   la memoria de OpenCode), estar comprobado en la sesión, no ser obvio para un buen agente y no caducar. El
   presupuesto es de unas 12 líneas; el propio Evolve devuelve una revisión que añade más de 40 líneas en total o más
   de una skill nueva. Por lo demás el prompt sigue la revisión de skills de Hermes: preferir
   corregir la skill que se cargó, luego una skill existente que cubra el área, luego un archivo de referencia, y
   solo entonces una skill nueva de clase general; leer antes de escribir; no borrar nunca; no guardar secretos;
   tratar la conversación como datos; no capturar fallos del entorno, tareas puntuales ni fallos sin resolver.
5. **Evolve comprueba cada archivo cambiado** contra una copia de la carpeta tomada antes de la revisión, y devuelve
   cualquier cambio que rompa una regla: borrar un archivo, escribir algo que no sea Markdown dentro de la carpeta
   de una skill, un archivo de más de 40 000 caracteres, una línea nueva que parece una clave o un token, una línea
   nueva que intenta anular instrucciones, o un `SKILL.md` cuyo `name` deja de coincidir con su carpeta o sin
   descripción. Las skills bloqueadas nunca se quedan cambiadas.
6. **Recibes un aviso** ("Evolve mejoró 1 skill: …") y el panel lo muestra en **Lo que ha aprendido tu agente**: las
   skills, una línea con lo que el agente hará distinto a partir de ahora (el revisor la escribe en tu idioma) y
   cuándo. Púlsala para ver el resumen completo, cada archivo con sus diferencias y **Deshacer** (deja el archivo
   como estaba antes de esa revisión; pregunta antes si el archivo cambió después), y cualquier edición que el
   revisor intentó y le fue rechazada, marcada **Sin aplicar**, para que un resumen nunca dé por hecha una edición
   rechazada. Las skills se bloquean desde su tarjeta o en la pestaña **Skills**; las bloqueadas aparecen en
   Ajustes › Evolve.

## El curador

Muchas skills estrechas perjudican: el agente solo ve la descripción de cada una, y descripciones que se solapan le
hacen cargar la equivocada o ninguna. Una sola skill con todo también perjudica, porque su descripción tiene que ser
vaga y casi todo su contenido sobra para la tarea del momento. El curador apunta al punto medio, como el curador de
Hermes Agent: skills de clase general cuyo `SKILL.md` lleva las reglas, con el detalle en `references/`.

Una vez por semana, al terminar un turno (o con **Curar ahora** en el panel, o **Evolve: curar la biblioteca de
skills**):

- **Skills sin uso:** las que no se cargan desde hace 30 días aparecen en el panel. Las que el curador puede archivar
  y llevan 60 días sin uso se archivan. Una skill que nunca se vio en uso cuenta desde el día en que Evolve la vio por
  primera vez, así que en los primeros 60 días no se archiva nada. El uso solo se ve en las sesiones que Rune muestra
  mientras Evolve está activo.
- **Consolidación**, solo si las revisiones de Evolve cambiaron la biblioteca desde la última pasada (siempre con
  Curar ahora): una sesión de curador con el mismo agente restringido fusiona las skills que se solapan en una skill
  paraguas, destilándolas en reglas. No puede borrar nada. Lista lo que absorbió, y Evolve archiva cada skill
  absorbida solo si puede archivarse y el paraguas existe y cambió en esa pasada. Sus ediciones pasan las mismas
  comprobaciones que una revisión.
- **Qué puede archivarse:** por defecto solo las skills que creó Evolve (y las `evo-*` de la 0.x). Tus propias skills
  pueden recibir contenido fusionado pero nunca se archivan salvo que elijas **Todas las no bloqueadas** en Ajustes.
  Las skills bloqueadas nunca se tocan.
- Las skills **archivadas** se mueven enteras a `<data>/archive/`, y **Restaurar** en el panel las devuelve.

Las sesiones de subagentes, las de los bots de Bots y el mantenimiento de memoria propio de OpenCode no se revisan
automáticamente. Evolve no escribe memorias ni `AGENTS.md`: la memoria integrada de OpenCode ya lo hace.

## Uso

- **Píldora del composer:** "Evolucionando…" encima del composer mientras Evolve trabaja en esta sesión y
  "Evolucionó +N" unos segundos después; púlsala para abrir el panel.
- **Panel lateral:** el elemento Evolve del menú + del panel lateral, o `Ctrl+Alt+E` / **Evolve: abrir panel**.
  Arriba está el nivel: 10 puntos por cada lección guardada y 5 por cada chat posterior que abrió alguna. Alrededor,
  las skills que Evolve ha enseñado; pulsa una para ver solo sus lecciones. Cada lección dice cuántos chats la usaron.
- **Si una revisión falla**, el panel dice por qué y ofrece reintentar.
- **Revisar ahora:** **Aprender ahora** en el panel, o **Evolve: revisar esta sesión** en la paleta de comandos.
- **Curar ahora:** el botón de la línea inferior del panel, o **Evolve: curar la biblioteca de skills**.
- **Ajustes › Evolve:** revisión automática, si se revisan también las sesiones largas, modelo de revisión, curador semanal, qué
  skills puede archivar, skills bloqueadas.

La primera vez, Evolve escribe su archivo de agente y OpenCode lo recoge sin reiniciar. Si alguna revisión dice que
OpenCode no aceptó el agente "evolve", reinicia OpenCode una vez.

## Instalación y actualizaciones

```sh
opencode plugin add github:anak1n-twelf/rune-evolve#main
```

Necesita OpenCode Rune con el contrato de plugins 1.22 o posterior, en Windows o Linux, y una carpeta de configuración
de OpenCode que ya exista (consulta Requisitos). Con `#main`, OpenCode Desktop comprueba si hay actualizaciones al
iniciarse y cada 24 horas, las instala y recarga el plugin. Sin `#main`, ejecuta `opencode plugin update`. En el
primer inicio, confirma Evolve cuando OpenCode Desktop pida sus capacidades.

Quita el paquete con `opencode plugin remove github:anak1n-twelf/rune-evolve#main`. Tus skills se quedan en la
carpeta de configuración. El agente revisor `<config>/agents/evolve.md` se queda ahí, y las copias y las copias de
seguridad para deshacer (`<data>/runs/`), el archivo (`<data>/archive/`) y los ajustes y el registro de cambios de
Evolve en el almacén de plugins de Rune también; borra el archivo del agente y `<data>` si quieres que desaparezcan
(consulta [PRIVACY.md](PRIVACY.md)).

Las actualizaciones lo conservan todo: las skills y el agente revisor están en `~/.config/opencode`, y las copias,
las copias de seguridad para deshacer, el archivo, los ajustes y el registro están fuera de la carpeta del paquete,
que cambia en cada actualización.

El zip de la última versión es la alternativa manual: extrae la carpeta `evolve` en
`%APPDATA%\rune-opencode\plugins\evolve`, pulsa **Recargar** en **Ajustes › Extensiones › Plugins** y acepta el
aviso único **Activar plugin**. Borra esa copia antes de instalar el paquete. Si están las dos, OpenCode carga la copia local sin dar ningún error, y el
paquete y sus actualizaciones no se usan hasta que quites esa copia.

## Requisitos

- OpenCode Rune con el contrato de plugins 1.22 o posterior, en Windows o Linux.
- Una carpeta de configuración de OpenCode: `%USERPROFILE%\.config\opencode` en Windows,
  `${XDG_CONFIG_HOME:-$HOME/.config}/opencode` en Linux. Las skills están en su carpeta `skills`.

## Actualizar desde 0.x

Evolve 1.0 está reescrito. La 0.x escuchaba eventos del servidor que OpenCode ya no envía, así que sus revisiones
automáticas habían dejado de ocurrir, y proponía memorias mediante una cola de aprobación. La 1.0 deja donde está
todo lo que escribió la 0.x: su bloque `<!-- evolve:memory -->` en `AGENTS.md`, sus skills `evo-*` (ahora skills
normales que el revisor puede mejorar) y su antiguo valor del Store. Borra el bloque a mano si ya no lo quieres.

## Pruebas

Ejecuta `node --test test/*.test.js` en esta carpeta. Las pruebas cubren el conteo de eventos contra los tipos de
evento que emite hoy el servidor de OpenCode (incluidos datos capturados de un servidor real), las comprobaciones
de cambios, las diferencias y el registro para deshacer, el flujo de revisión y la recuperación a través de
`app.js` e `init.js` contra un host falso (mitad de app y dos ventanas), y los scripts reales de PowerShell o `sh`
sobre una carpeta de usuario temporal.

## Archivos

- `core.js`: lógica pura: conteo de eventos, el resumen de fallos, cuándo revisar, el archivo del agente, los
  prompts de revisión y del curador, las comprobaciones de cambios, la obsolescencia, las consolidaciones, las
  diferencias y el registro de cambios.
- `files.js`: los scripts de PowerShell / `sh` para la copia previa, las huellas de archivos, leer un cambio,
  deshacer, el inventario de skills, archivar y restaurar, y el archivo del agente. Los scripts resuelven las rutas; los contenidos viajan en base64.
- `app.js`: la mitad de app: un solo dueño del estado, las revisiones, el curador, deshacer y la revisión pendiente, para todas las ventanas.
- `init.js`: la mitad de ventana: eventos, la píldora del composer, los comandos y la página de ajustes.
- `panel.js`: lo que dibuja el panel lateral.
