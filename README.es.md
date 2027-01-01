<div align="center">

# Evolve para OpenCode Rune

**Tu agente mejora sus propias skills después de trabajar, con las diferencias y un Deshacer en cada cambio.**

[![Licencia: MIT](https://img.shields.io/badge/licencia-MIT-blue.svg)](LICENSE)
[![Versión](https://img.shields.io/github/v/release/anak1n-twelf/rune-evolve?label=versi%C3%B3n)](https://github.com/anak1n-twelf/rune-evolve/releases/latest)
[![OpenCode Rune](https://img.shields.io/badge/OpenCode%20Rune-contrato%20JS%201.22-6f42c1)](https://github.com/anomalyco/opencode-rune)
[![Plataforma](https://img.shields.io/badge/plataforma-Windows%20%C2%B7%20Linux-2ea44f)](#requisitos)

**[English](README.md)** · **Español**

[Funciones](#funciones) · [Instalación](#instalación) · [Instalar con un agente](#instalar-con-un-agente) ·
[Actualizar](#actualizar) · [Repositorio](#estructura-del-repositorio) · [Documentación](#documentación-del-proyecto)

</div>

![Corriges al agente en un chat, Evolve lo revisa en segundo plano y la skill release-notes gana una regla, que se ve con sus diferencias](docs/images/demo.gif)

<p align="center"><sub>Una revisión real en un proyecto de ejemplo, con las esperas aceleradas.</sub></p>

Cuando una sesión arregló un fallo o recibió una corrección tuya, Evolve lee lo que pasó y actualiza las skills de tu carpeta
de OpenCode. La próxima vez, el agente carga esa skill y empieza desde lo aprendido. La idea sigue la revisión de skills de
[Hermes Agent](https://github.com/NousResearch/hermes-agent).

> **Evolve 1.0 funciona distinto de la 0.x.** Edita skills **sin preguntar antes**: la revisión automática viene
> activada y cada cambio se puede deshacer desde el panel. Ya no guarda memorias ni toca `AGENTS.md`. Para revisar solo
> cuando tú lo pidas, desactiva la revisión automática en **Ajustes › Evolve**.

- **Solo con evidencia.** Una sesión se revisa cuando corregiste al agente, o cuando un comando falló y la sesión encontró lo
  que funciona. Como mucho una vez por hora y sesión, y no guardar nada es lo normal.
- **Con límites.** El revisor usa su propio agente, que OpenCode limita a leer y editar la carpeta de skills: sin shell, sin
  web y sin los archivos del proyecto.
- **Todo se comprueba y se deshace.** Ves las diferencias de cada archivo, con **Deshacer**. Bloquea las skills que no quieras tocar.
- **Una biblioteca ordenada.** Un curador semanal fusiona skills que se solapan y archiva las que no se usan; **Restaurar** las devuelve.

## Funciones

### Revisiones

Cuando termina un turno y hay algo que aprender, Evolve bifurca la sesión en otra archivada. El revisor prefiere corregir la
skill que se usó, luego una existente, y solo entonces crea una nueva (una como mucho por revisión). Un aviso dice qué
skills mejoraron.

### El panel

Se abre con **Ctrl+Alt+E**. Arriba, un nivel que crece con cada lección y con cada chat posterior que la usa, con tus skills
alrededor. Debajo, cada lección dice lo que el agente hará distinto y cuántos chats la han abierto. Pulsa una para ver el
resumen, las diferencias por archivo, **Deshacer** y las ediciones rechazadas, marcadas **Sin aplicar**. Si una revisión
automática falla, el panel dice por qué y ofrece repetirla.

<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="docs/images/panel-light.png">
    <img src="docs/images/panel-dark.png" width="520" alt="El panel de Evolve: nivel 3, un mapa con ocho skills y la última lección al principio de la lista">
  </picture>
</p>

<p align="center"><img src="docs/images/diff.png" width="620" alt="Una lección abierta, con su resumen y la línea añadida a la skill"></p>

La pestaña **Skills** muestra cuántas lecciones tiene cada skill y cuántos chats la han abierto desde entonces. Su candado
la deja como está.

<p align="center"><img src="docs/images/skills.png" width="620" alt="La pestaña Skills: cada skill con sus lecciones, los chats que la abrieron y un candado"></p>

### El curador

Una vez por semana, o cuando lo pidas en el panel, fusiona skills que se solapan y archiva las que llevan 60 días sin uso. Por
defecto solo archiva las que creó Evolve, nunca las tuyas.

### Seguridad

Evolve compara cada archivo cambiado con una copia previa y devuelve borrados, archivos que no son Markdown o demasiado
grandes, líneas que parecen claves, líneas que intentan anular instrucciones, revisiones de más de 40 líneas y cualquier
cambio en una skill bloqueada. Los detalles están en [SECURITY](SECURITY.md) (en inglés).

### Lo que cuesta una revisión

La revisión corre en el modelo de la propia sesión, salvo que elijas otro en Ajustes › Evolve, y consume su cuota. **Envía la
conversación al proveedor de ese modelo.** Consulta la [privacidad](evolve/PRIVACY.md).

## Instalación

```sh
opencode plugin add github:anak1n-twelf/rune-evolve#main
```

### Requisitos

- **Windows o Linux.**
- **OpenCode Rune** con plugins de JavaScript (contrato 1.22 o posterior).
- La carpeta de configuración de OpenCode debe existir (`%USERPROFILE%\.config\opencode` en Windows,
  `${XDG_CONFIG_HOME:-$HOME/.config}/opencode` en Linux); Evolve no la crea. Las skills están en su carpeta `skills`.

Con `#main`, OpenCode Desktop comprueba si hay actualizaciones al iniciarse y cada 24 horas, las instala y recarga el
plugin. En el primer inicio, confirma Evolve cuando OpenCode Desktop pida sus capacidades. Abre **Ajustes › Evolve**
para elegir el modelo de revisión o desactivar la revisión automática; bloquea una skill desde su tarjeta en
**Detalles**, en el panel.

Quita el paquete con `opencode plugin remove github:anak1n-twelf/rune-evolve#main`. Tus skills se quedan en su
carpeta. El agente revisor `<config>/agents/evolve.md`, las copias y las copias de seguridad para deshacer en
`<data>/runs/`, las skills archivadas en `<data>/archive/` y los ajustes y el registro de cambios de Evolve en el
almacén de plugins de Rune también se quedan; consulta [PRIVACY](evolve/PRIVACY.md) para borrarlos.

**¿Vienes del zip o de una copia manual?** Borra `%APPDATA%\rune-opencode\plugins\evolve` antes de instalar el
paquete. Si están las dos, OpenCode carga la copia local sin dar ningún error, y el
paquete y sus actualizaciones no se usan hasta que quites esa copia.

### Instalación manual (zip)

1. Descarga `evolve-*.zip` de la [última versión](https://github.com/anak1n-twelf/rune-evolve/releases/latest) y
   extrae la carpeta `evolve` en la carpeta de plugins de Rune. En Windows es
   `%APPDATA%\rune-opencode\plugins\evolve`.
2. En Rune, abre **Ajustes › Extensiones › Plugins**, pulsa **Recargar** y acepta el aviso único **Activar plugin**.
3. Abre **Ajustes › Evolve** para elegir el modelo de revisión o desactivar la revisión automática. Bloquea una skill desde su tarjeta en **Detalles**, en el panel.

La guía completa está en [`evolve/README.es.md`](evolve/README.es.md).

## Instalar con un agente

Copia este prompt en OpenCode (o en cualquier agente con acceso a shell) en la máquina Windows. GitHub añade un botón
de copiar al bloque.

```text
Install the Evolve plugin for OpenCode Rune on this Windows machine.

1. Check for an older manual copy at %APPDATA%\rune-opencode\plugins\evolve. If it is a junction or reparse point,
   stop and tell me: it is a development checkout. If it is a normal folder, stop and ask me before removing it; while both exist,
   OpenCode loads that folder instead of the package.
2. Run: opencode plugin add github:anak1n-twelf/rune-evolve#main
   If opencode is not on PATH, use the opencode CLI shipped with OpenCode Rune.
3. Do not edit other plugins or other entries in opencode.json, and do not change anything under
   %USERPROFILE%\.config\opencode (skills, agents, AGENTS.md); Evolve writes its own reviewer agent file there.
4. Do not start, restart or reconfigure Rune. Report the installed version and tell me to confirm Evolve when
   OpenCode Desktop asks for its capabilities, and to reload it in Settings > Extensions > Plugins or restart Rune
   if it does not appear. Also tell me that Evolve edits my skills automatically (with Undo) unless I turn automatic
   review off in Settings > Evolve.

If anything fails, stop and show me the error.
```

El agente necesita acceso a la red; no hacen falta permisos de administrador ni claves. Tus skills, el archivo del
agente y el estado de Evolve están fuera del paquete. La instalación no cambia tu `AGENTS.md` ni tus skills.

## Actualizar

Con `#main`, OpenCode Desktop comprueba si hay actualizaciones al iniciarse y cada 24 horas, las instala y recarga el
plugin. Sin `#main`, ejecuta `opencode plugin update`.

Las actualizaciones lo conservan todo: tus skills y `<config>/agents/evolve.md` están en `~/.config/opencode`, las
copias, las copias de seguridad para deshacer y las skills archivadas en `<data>`
(`%USERPROFILE%\.local\share\opencode\evolve` en Windows,
`${XDG_DATA_HOME:-$HOME/.local/share}/opencode/evolve` en Linux), y los ajustes y el registro de cambios de Evolve
en el almacén de plugins de Rune. Todo está fuera de la carpeta del paquete, que cambia en cada actualización. Lo que
escribió la 0.x (su bloque de `AGENTS.md` y las skills `evo-*`) se queda donde está.

## Estructura del repositorio

| Ruta | Qué es |
| --- | --- |
| `evolve/` | El plugin: `plugin.toml`, `app.js`, `init.js`, `panel.js`, `core.js`, `files.js`, locales, tests, README (EN/ES), PRIVACY, CHANGELOG |
| `evolve/app.js` | La mitad de app: un solo dueño del estado, las revisiones, el curador y deshacer para todas las ventanas |
| `evolve/init.js` | La mitad de ventana: eventos, la píldora del composer, los comandos y los Ajustes |
| `evolve/panel.js` | Lo que dibuja el panel lateral |
| `evolve/core.js` | Lógica pura: cuándo revisar, prompts, comprobaciones, diferencias y estado |
| `evolve/files.js` | Los scripts de PowerShell y `sh` para copias, deshacer, archivar y el archivo del agente |
| `evolve/locales/` | Textos en inglés y español |
| `evolve/test/` | Tests de Node (`node --test "test/*.test.js"` desde `evolve/`) |
| `docs/images/` | El clip y las capturas de esta página |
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
