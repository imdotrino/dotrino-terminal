---
name: dotrino-terminal-send
description: Mandarle al dueño, a su teléfono o a sus otros aparatos (llega al messenger de Dotrino como una conversación con esta máquina), un texto, un audio, un vídeo, una imagen o cualquier archivo de hasta 8 MB, y leer lo que conteste. Úsalo cuando el usuario pida «mándame», «envíame al teléfono», «pásame la vista previa», «mándame el audio/vídeo», «avísame al móvil», o cuando quieras que revise un resultado multimedia desde su aparato. Órdenes: `dotrino-terminal send [--to <aparato>] [--file <ruta>] [texto]` y `dotrino-terminal inbox [--wait]`. Solo funciona con el agente de Dotrino Terminal corriendo y la máquina enlazada a su bóveda.
---

# Mandar algo a los aparatos del dueño (Dotrino Terminal)

El agente de Dotrino Terminal de esta máquina es un aparato de la cuenta del dueño. Puede mandarle
a sus otros aparatos (el teléfono, el navegador) un mensaje del messenger, sellado de punta a punta.
En el messenger sale como una conversación con esta máquina, con su nombre del acta. Si el aparato
está apagado, el mensaje espera 24 horas y le suena el aviso al encenderse.

## Mandar

```bash
dotrino-terminal send "Listo el render, ¿te gusta?"                    # solo texto, a todos sus aparatos
dotrino-terminal send --file /tmp/preview.mp4 "Vista previa del vídeo"  # con un archivo
dotrino-terminal send --file voz.ogg --to "Teléfono"                   # a un aparato, por su nombre
dotrino-terminal send --devices                                        # a quién se le puede mandar
dotrino-terminal send --to "Tablet" --no-wait "Sigo con el render"      # sin esperar el acuse
```

- **Hasta 8 MB por archivo.** Para un vídeo largo, manda una vista previa: recórtalo y bájale la
  resolución antes (`ffmpeg -i in.mp4 -t 20 -vf scale=-2:480 -c:v libx264 -crf 30 -c:a aac -b:a 64k out.mp4`).
  Audio corto: `ffmpeg -i in.wav -c:a libopus -b:a 48k out.ogg`.
- El messenger reproduce dentro del chat audio y vídeo en formatos que el navegador del teléfono
  abre: **MP4 (H.264/AAC), WebM, MP3, M4A, OGG/Opus**. Otro formato llega como archivo para bajar.
  El tipo sale de la extensión; `--mime <tipo>` lo fuerza.
- `«-»` como texto lo lee de la entrada estándar.
- **«salió para» no es «le llegó».** Con `--to` espera el acuse (60 s, más 20 s por MB) y dice `recibido en: …`
  o `sin acuse…`; solo lo primero quiere decir que le llegó. Sin acuse se sigue intentando 7 días, también tras
  reiniciar el agente. Sin `--to` va a todos y no se espera (`--wait` lo pide); un archivo de más de 768 KB
  a todos abre un túnel por aparato y los proveedores lo bloquean: a uno, con `--to`.
- **Cada consola tiene su propio hilo en el messenger**, con el título de su tarjeta. Desde fuera de una consola,
  `--chat "Videos"` manda a un hilo con ese nombre (el mismo nombre, el mismo hilo).
- Con `--json`, el `id` del mensaje, la lista y, si se esperó, `acked`.

## Leer lo que contesta

```bash
dotrino-terminal inbox                 # todo lo que llegó; «•» es lo que nadie había leído
dotrino-terminal inbox --unread        # solo lo que falta leer (y lo deja leído)
dotrino-terminal inbox --wait 600      # espera hasta 10 min a lo siguiente que llegue
dotrino-terminal inbox --since <id>    # solo lo posterior a ese mensaje
dotrino-terminal inbox --json
```

Si contesta con un archivo, sale la ruta donde se guardó (`<perfil>/inbox/`, se borra a los 7 días).

**Lo que el dueño escriba en el hilo de esta consola te llega escrito aquí**, como un mensaje suyo normal; si pulsó
«Responder», empieza por `[Respuesta a «…»]` con lo que decía tu mensaje. No hace falta `inbox` para eso; `inbox` es
para lo que conteste a un hilo de `--chat` o al de la máquina. Cada entrada dice a qué contesta (`about` con `--json`).
La bandeja se guarda cifrada: sigue ahí al reiniciar el agente.

## Cuándo no

- No mandes sin que el usuario lo pida o sin que la tarea lo justifique: cada mensaje le suena en
  el teléfono.
- Nada de secretos (claves, tokens) aunque vaya cifrado: queda en el historial de sus aparatos.

## Si falla

- `this profile's agent is not running` → el agente no corre (`dotrino-terminal service`).
- `not-linked` → la máquina no está enlazada a una bóveda (`dotrino-terminal link`).
- `no-devices` → no hay otros aparatos en el acta; `no-match` → `--to` no coincide (`--devices`).
- `too-big` / `too-big-for-queue` → pasa de 8 MB: recórtalo.
- El agente no contestó → es anterior a la 0.58.0: actualizar y reiniciar.
