<div align="center">

# Evolve para OpenCode Rune

**Tu agente mejora sus propias skills después de trabajar, con las diferencias y un Deshacer en cada cambio.**

[![Licencia: MIT](https://img.shields.io/badge/licencia-MIT-blue.svg)](LICENSE)
[![Versión](https://img.shields.io/github/v/release/anak1n-twelf/rune-evolve?label=versi%C3%B3n)](https://github.com/anak1n-twelf/rune-evolve/releases/latest)
[![OpenCode Rune](https://img.shields.io/badge/OpenCode%20Rune-contrato%20JS%201.22-6f42c1)](https://github.com/anomalyco/opencode-rune)
[![Plataforma](https://img.shields.io/badge/plataforma-Windows%20%C2%B7%20Linux-2ea44f)](#requisitos)

**[English](README.md)** · **Español**

[Recorrido](#recorrido) · [Instalación](#instalación) · [Instalar con un agente](#instalar-con-un-agente) ·
[Actualizar](#actualizar) · [Repositorio](#estructura-del-repositorio) · [Documentación](#documentación-del-proyecto)

</div>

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

Se abre con **Ctrl+Alt+E**. **Lo que ha aprendido tu agente** muestra cada revisión con una línea sobre lo que hará distinto.
**Detalles** enseña el resumen, las diferencias por archivo, **Deshacer** y las ediciones rechazadas, marcadas **Sin aplicar**.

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

### Requisitos

- **Windows o Linux.**
- **OpenCode Rune** con plugins de JavaScript (contrato 1.22 o posterior).
- La carpeta de configuración de OpenCode debe existir (`%USERPROFILE%\.config\opencode` en Windows,
  `${XDG_CONFIG_HOME:-$HOME/.config}/opencode` en Linux); Evolve no la crea.

### Pasos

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
   that Evolve 1.0 edits my skills automatically (with Undo) unless I turn automatic review off in Settings > Evolve.

If anything fails, stop and show me the error. Do not delete anything outside the target and the backup folder.
```

El agente necesita PowerShell y acceso a la red; no hacen falta permisos de administrador. No interviene ninguna
clave. Tus ajustes siguen en el almacén de Rune, y la instalación no cambia tu `AGENTS.md` ni tus skills.

## Actualizar

Rune actualiza la aplicación, no sus plugins. Instala una versión nueva reemplazando la carpeta `evolve` y
recargando (**Ajustes › Extensiones › Plugins › Evolve › Recargar**). El estado de Evolve se guarda en el almacén de
plugins de Rune, fuera de la carpeta. Lo que escribió la 0.x (su bloque de `AGENTS.md` y
las skills `evo-*`) se queda donde está.

## Estructura del repositorio

| Ruta | Qué es |
| --- | --- |
| `evolve/` | El plugin: `plugin.toml`, `app.js`, `init.js`, `core.js`, `files.js`, locales, tests, README (EN/ES), PRIVACY, CHANGELOG |
| `evolve/app.js` | La mitad de app: un solo dueño del estado, las revisiones, el curador y deshacer para todas las ventanas |
| `evolve/init.js` | La mitad de ventana: eventos, el panel lateral, la píldora del composer, los comandos y los Ajustes |
| `evolve/core.js` | Lógica pura: cuándo revisar, prompts, comprobaciones, diferencias y estado |
| `evolve/files.js` | Los scripts de PowerShell y `sh` para copias, deshacer, archivar y el archivo del agente |
| `evolve/locales/` | Textos en inglés y español |
| `evolve/test/` | Tests de Node (`node --test "test/*.test.js"` desde `evolve/`) |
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
