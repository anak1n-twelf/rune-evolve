<div align="center">

# Evolve para OpenCode Rune

**Un revisor silencioso que propone memorias y skills a partir de tus sesiones, y no guarda nada hasta que lo apruebas.**

[![Licencia: MIT](https://img.shields.io/badge/licencia-MIT-blue.svg)](LICENSE)
[![Versión](https://img.shields.io/github/v/release/anak1n-twelf/rune-evolve?label=versi%C3%B3n)](https://github.com/anak1n-twelf/rune-evolve/releases/latest)
[![OpenCode Rune](https://img.shields.io/badge/OpenCode%20Rune-contrato%20JS%201.15-6f42c1)](https://github.com/anomalyco/opencode-rune)
[![Plataforma](https://img.shields.io/badge/plataforma-Windows%20%C2%B7%20Linux-2ea44f)](#requisitos)

**[English](README.md)** · **Español**

[Recorrido](#recorrido) · [Instalación](#instalación) · [Instalar con un agente](#instalar-con-un-agente) ·
[Actualizar](#actualizar) · [Repositorio](#estructura-del-repositorio) · [Documentación](#documentación-del-proyecto)

</div>

![Evolve para OpenCode Rune](evolve/docs/images/hero.png)

Evolve da a OpenCode Rune un bucle de automejora para agentes. Después de una sesión, bifurca la conversación en un
revisor silencioso que busca lo que merece guardarse: reglas permanentes que dijiste, errores que se resolvieron y
tareas que repites. Lo que encuentra vuelve como propuestas en una píldora sobre el compositor y un panel lateral. Tú apruebas lo
que se guarda, en un bloque de `AGENTS.md` o en un skill `evo-*`, y puedes deshacerlo después.

- **Nada se guarda sin ti** por defecto. Cada memoria y cada skill espera tu aprobación, y todo lo guardado tiene
  Deshacer.
- **Las memorias necesitan tus propias palabras.** Una memoria solo se propone con una cita literal de una regla
  permanente que dijiste.
- **Los errores que resolviste se recuerdan.** Una llamada de herramienta que falló y se arregló después en la
  sesión se convierte en una lección.
- **Tú eliges lo que cuesta una revisión.** El revisor corre en un modelo de análisis que eliges, con los
  gratuitos primero.

## Recorrido

### El panel lateral

![El panel lateral de Evolve: métricas, una propuesta pendiente con su ámbito y lo recién aprendido](evolve/docs/images/side-panel.png)

Una píldora sobre el compositor muestra Evolve de un vistazo: un número atenuado con las memorias que lee la sesión,
el número de novedades cuando hay algo que ver, **Evolucionando…** mientras corre una revisión y **Evolved +N**
unos segundos cuando aprendió algo. Al pulsarla, o el birrete de la cabecera, el menú **+** del panel lateral o
**Ctrl+Alt+E**, se abre el panel lateral: propuestas pendientes, lo recién aprendido (con Deshacer), las memorias de
este proyecto y tus skills. Pasa el ratón por un skill para ver qué hace; el botón de papelera borra una memoria o un
skill, con una segunda pulsación para confirmar.

### Tus palabras se vuelven reglas

Una revisión arranca sola cuando dices una regla ("nunca…", "siempre…", "a partir de ahora…") o corriges al agente
("no, aquí es pnpm test"), aunque la charla no use herramientas. Una corrección se guarda como regla reutilizable con
tu cita y la marca **De tu corrección**. En el modo por defecto Evolve pregunta antes; con **Memorias automáticas**
tus reglas y correcciones se guardan al momento, con Deshacer.

### Convive con Bots

Los mensajes de otros bots, sus respuestas, las rutinas y las llamadas nunca cuentan como tus palabras, y las notas
ocultas `<!-- remember -->` de un bot nunca sirven de prueba. En la sesión de un bot, el bot guarda lo personal (tu
nombre, tus gustos); Evolve solo propone reglas de trabajo para todos los agentes y marca una propuesta que el bot ya
recuerda.

### Cómo funciona una revisión

![El popover de aprobación con una propuesta pendiente](evolve/docs/images/popover.png)

Ejecuta **Evolve: revisar sesión actual** desde la paleta de comandos, o activa la revisión automática en
Ajustes (una sesión se revisa cuando queda inactiva tras un número de llamadas de herramienta que eliges, 15 por
defecto, o cuando dices una regla). Entonces Evolve:

1. **Bifurca** la sesión en un revisor archivado con el agente `plan` y le envía un prompt autocontenido: sin
   herramientas, sin skills, sin lectura de archivos.
2. El revisor responde un único bloque JSON con hechos que dijiste (cada uno con una cita literal tuya) y como
   máximo un skill `evo-*` para crear o mejorar.
3. Evolve **valida** la respuesta: secretos, formatos, disparador, secciones, tamaños y evidencia de que de verdad
   lo dijiste. Lo inválido se descarta en silencio.
4. Lo válido pasa a ser **propuestas** en la píldora, el chip del birrete de la cabecera y el panel lateral. Abre **Ver detalles** para
   ver el skill completo, tus propias palabras o el resultado observado de la herramienta, y luego **Aprueba** o
   descarta.

### Memorias, con cita

Una memoria necesita una cita donde declares una regla permanente ("siempre", "nunca", "a partir de ahora", "la
próxima vez", "recuerda", "prefiero"). Una petición puntual o una deducción por tono o tema nunca se guarda. Las
memorias aprobadas van a un bloque gestionado `<!-- evolve:memory -->` de `AGENTS.md`; el resto del archivo no se
toca.

### Lecciones de errores resueltos

El revisor busca llamadas de herramienta que fallaron o se atascaron y se resolvieron más tarde en la misma sesión.
Guarda lo que falla y lo que funciona en su lugar; hay que citar tanto el fallo como un resultado correcto posterior.
Las lecciones se escriben en el mismo bloque como líneas "Pitfall", así que el agente va directo a la solución la
próxima vez.

### Skills para trabajo repetido

Un skill nuevo necesita un id de patrón para su tipo de tarea y solo se ofrece cuando el mismo patrón aparece en una
segunda sesión (de 1 a 4 sesiones, 2 por defecto); las tareas de un solo día nunca se convierten en skills. Los
skills se escriben en `skills/<id>/SKILL.md` dentro de la carpeta de configuración de OpenCode, y solo con ids
`evo-*`. Ajustes los lista con su último uso, y uno sin usar durante 30 días (14, 30, 60 o 90 días) se puede
desactivar o conservar.

### Por proyecto o global

El revisor etiqueta cada elemento como `project` (una ruta, puerto, comando, script, API o convención de este
repositorio) o `global` (solo lo que valdría también en un repositorio ajeno: tu idioma, estilo de escritura, esta
máquina, su shell y sus herramientas). Los de proyecto van a un bloque de `<raíz del proyecto>/AGENTS.md`, los
globales al `AGENTS.md` global. Una etiqueta junto a cada elemento te deja cambiarla antes de aprobar. Evolve nunca
crea un `AGENTS.md` en un proyecto que guarda sus instrucciones en `CLAUDE.md` o `CONTEXT.md`.

### Modos de aprobación y Deshacer

Ajustes › Evolve › Aprobación tiene tres modos: **Preguntar siempre** (por defecto), **Memorias solas, skills
preguntan** y **Todo automático**. Lo que se guarda solo aparece en **Aprendido** dentro del chip, con un botón
**Deshacer** que devuelve lo que había antes, o borra un skill que Evolve creó.

### Las reglas repetidas se refuerzan

Lo ya conocido no se vuelve a proponer, con una excepción. Una regla que repites con tus propias palabras se
refuerza: se guarda al instante, incluso en modo Preguntar (con Deshacer), se mueve de nuevo al principio del bloque
de `AGENTS.md` y se cuenta.

### Los rechazos se recuerdan 30 días

![Ajustes › Evolve: memorias por proyecto, aprendido hasta ahora, rechazado recientemente y mantenimiento de skills](evolve/docs/images/settings-learned.png)

Descartar una propuesta, o deshacer una memoria o lección nueva, se recuerda durante 30 días: su tipo, tema, texto o
patrón del skill y una descripción corta, nunca tus citas ni el cuerpo de un skill. Al revisor se le dice que no lo
proponga otra vez, y Evolve descarta una memoria o lección con el mismo texto en el mismo destino. **Rechazado hace
poco** en Ajustes muestra cuántos hay, y **Olvidar rechazos** vacía esa lista y nada más.

### Lo que cuesta una revisión

![Ajustes › Evolve: los interruptores de funciones y el modelo de análisis](evolve/docs/images/settings-features.png)

Sin una elección, el fork revisor correría en el modelo de la propia sesión, que puede ser un plan de pago. Ajustes
› Evolve › **Modelo de análisis** elige el modelo en el que corre (los gratuitos salen primero), con **Reserva
1** y **Reserva 2** detrás. Si un modelo elegido desaparece del catálogo o el servidor lo rechaza, Evolve prueba
el siguiente, luego cualquier modelo gratuito del catálogo y, solo como último recurso, el modelo de la propia
sesión, así que una revisión nunca se omite. Elegir **Modelo de la sesión** lo usa a propósito. Las revisiones
automáticas llevan freno: tras la primera revisión automática de una sesión, la siguiente necesita al menos 50
llamadas de herramienta más. Las revisiones manuales siempre se ejecutan.

**La revisión envía la conversación al proveedor del modelo de análisis.** Consulta la
[privacidad](evolve/PRIVACY.md).

### Doce interruptores de funciones

Ajustes › Evolve › **Funciones** activa o desactiva cada parte: revisión automática, memorias, lecciones, skills,
memorias por proyecto, refuerzo de reglas repetidas, la guarda de rechazados recientemente, avisos de pérdida,
mantenimiento de skills, el chip de la cabecera, la píldora del compositor y el menú lateral. Todas empiezan activadas salvo la revisión automática. Desactivar una solo detiene nuevas
propuestas, avisos o paneles; no se borra nada de lo guardado.

### Seguridad

- **Filtro de secretos.** Las memorias, lecciones, skills y citas que parecen credenciales se descartan antes de
  guardar nada.
- **Comprobación de evidencia.** Las citas y su orden se verifican contra los últimos 100 mensajes de la sesión.
- **Bloque gestionado, con copia de seguridad.** Solo cambia el bloque `<!-- evolve:memory -->` de `AGENTS.md`. El
  archivo global tiene una copia de seguridad al lado, y una escritura se rechaza si el archivo cambió desde que
  Evolve lo leyó.
- **Solo ids `evo-*`.** Un skill que Evolve no creó nunca se sobrescribe.

Los detalles están en [SECURITY](SECURITY.md) (en inglés).

## Instalación

### Requisitos

- **Windows o Linux.**
- **OpenCode Rune** con plugins de JavaScript (contrato 1.15 o posterior).
- La carpeta de configuración de OpenCode debe existir (`%USERPROFILE%\.config\opencode` en Windows,
  `${XDG_CONFIG_HOME:-$HOME/.config}/opencode` en Linux); Evolve no la crea.

### Pasos

1. Descarga `evolve-*.zip` de la [última versión](https://github.com/anak1n-twelf/rune-evolve/releases/latest) y
   extrae la carpeta `evolve` en la carpeta de plugins de Rune. En Windows es
   `%APPDATA%\rune-opencode\plugins\evolve`.
2. En Rune, abre **Ajustes › Extensiones › Plugins**, pulsa **Recargar** y acepta el aviso único **Activar plugin**.
3. Abre **Ajustes › Evolve** y elige el modelo de análisis y sus alternativas.

La guía completa está en [`evolve/README.es.md`](evolve/README.es.md).

## Instalar con un agente

Copia este prompt en OpenCode (o en cualquier agente con acceso a shell) en la máquina Windows. GitHub añade un botón
de copiar al bloque.

```text
Install the Evolve plugin for OpenCode Rune on this Windows machine.

Source: https://github.com/anak1n-twelf/rune-evolve (latest release)
Target: %APPDATA%\rune-opencode\plugins\evolve

1. Read the latest release with the GitHub API. Download the asset named evolve-*.zip to a temp folder.
2. Check that the zip contains evolve/plugin.toml and evolve/init.js, and read the version from plugin.toml.
3. If the target exists and is a junction or reparse point, stop and tell me: that is a development checkout and
   I should update it with git pull instead. Do not replace it.
4. If the target exists as a normal folder, copy it to %APPDATA%\rune-opencode\plugin-backups\evolve-<timestamp>
   first.
5. Replace the target with the evolve/ folder from the zip.
6. Do not start, restart or reconfigure Rune.
7. Report the installed version and tell me to reload: Settings > Extensions > Plugins > Evolve > Reload, then
   to choose the analysis model in Settings > Evolve.

If anything fails, stop and show me the error. Do not delete anything outside the target and the backup folder.
```

El agente necesita PowerShell y acceso a la red; no hacen falta permisos de administrador. No interviene ninguna
clave. Tus memorias y ajustes siguen en el almacén de Rune, y tu `AGENTS.md` y tus skills quedan como estaban.

## Actualizar

Rune actualiza la aplicación, no sus plugins. Instala una versión nueva reemplazando la carpeta `evolve` y
recargando (**Ajustes › Extensiones › Plugins › Evolve › Recargar**). El estado de Evolve se guarda en el almacén de
plugins de Rune, fuera de la carpeta. Los bloques gestionados de `AGENTS.md` y los skills `evo-*` son archivos, así
que una actualización no los toca.

## Estructura del repositorio

| Ruta | Qué es |
| --- | --- |
| `evolve/` | El plugin: `plugin.toml`, `init.js`, `model.js`, `files.js`, locales, tests, capturas, README (EN/ES), PRIVACY, CHANGELOG |
| `evolve/init.js` | Revisiones, eventos, el chip de la cabecera, la píldora, el panel lateral, el popover y los Ajustes |
| `evolve/model.js` | Lógica pura: análisis, validación, renderizado y estado |
| `evolve/files.js` | Los escritores protegidos de PowerShell y `sh` para skills y `AGENTS.md` |
| `evolve/locales/` | Textos en inglés y español |
| `evolve/test/` | Tests de Node (`node --test "test/*.test.js"` desde `evolve/`) |
| `evolve/docs/images/` | Capturas usadas en los README |
| `.github/` | Flujos de CI, plantillas de issues y plantilla de pull request |

## Documentación del proyecto

- [Guía y referencia del plugin](evolve/README.es.md) · [README in English](README.md)
- [Privacidad](evolve/PRIVACY.md): qué se guarda, dónde y qué envía una revisión (en inglés)
- [Registro de cambios](evolve/CHANGELOG.md)
- [Política de seguridad](SECURITY.md) · [Contribuir](CONTRIBUTING.md) · [Código de conducta](CODE_OF_CONDUCT.md)

## Desarrollo

Sin paso de compilación y sin npm install. Ejecuta los tests con Node 22 o posterior, desde la carpeta del plugin:

```sh
cd evolve
node --test "test/*.test.js"
```

Para probar un cambio en Rune, enlaza la carpeta `evolve` en la carpeta de plugins de Rune y pulsa **Recargar** en
Ajustes › Extensiones › Plugins.

## Licencia

[MIT](LICENSE). Evolve es un plugin independiente y no está afiliado al proyecto OpenCode.
