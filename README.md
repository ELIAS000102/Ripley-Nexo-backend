# Ripley Track Backend

API NestJS que actúa como capa intermedia hacia las APIs corporativas de Ripley, para Perú y
Chile. Da servicio a un panel web y a una agente de IA que conversa por chat.

Cubre estas áreas de la operación logística:

- **Agendas de picking, despacho, recepción y transferencia** — la capacidad de cada día:
  cuánto hay asignado, cuánto se lleva ocupado y si el día acepta pedidos. Lo que un almacén
  puede preparar, lo que un operador puede repartir, lo que una oficina puede recibir y lo
  que una sucursal de stock puede transferir a un clúster de destino.
- **Reporte de centros de distribución** — el uso de capacidad de los CDs, por jornada y por
  día. Qué almacenes y qué jornadas lo forman se configura por país, sin tocar el código.
- **Reporte ST** — las tiendas abastecidas desde un CD, por grupos: la capacidad de su
  recepción y de la transferencia que llega a ellas, día por día, unidas por la matriz base o,
  en las recepciones de su vigencia en cada tienda, por la de un evento.
- **Configuración de tipos de servicio** — qué servicios tiene cada operador logístico, con
  sus horas de corte, y la activación o desactivación en bloque.
- **Transferencias entre sucursales** — qué días se puede mover stock entre dos almacenes y
  cuántos días tarda.
- **Simulación de entregas** — cuándo llegaría un pedido, antes de venderlo.
- **Lead time** — lo que pasa la operación en Excel, en **grupos** por país, cada uno con
  nombre y descripción:
  - **de matrices**, por tienda: qué día se transfiere, recepciona y despacha lo vendido (el
    grupo "Matriz ST" es el que cruza el reporte ST);
  - **de mallas**, una por operador logístico y flujo (S, OP…): qué día va en tránsito, se
    recoge y se despacha.

  Cada grupo tiene una base (Valle en Chile, Regular en Perú) y los eventos temporales que haga
  falta (Cyber, Navidad…) con su vigencia, y calcula cuándo se despacha lo vendido una fecha.
- **Rutinas** — trabajo que la agente hace sola, a su hora: tareas en orden, cada una con
  pasos de instrucciones estrictas, en los días y horas que se le den, en la hora de su país.
  Corren con la cuenta de quien las creó, se crean apagadas y solo se activan tras una prueba
  correcta de su última versión. Una prueba las recorre enteras sin cambiar ninguna agenda; si
  un paso falla, la rutina se detiene y avisa, y al reanudarla se reintenta esa tarea.
- **Notificaciones** — una campana con los avisos de las rutinas. Cada aviso lleva al chat
  «Notificaciones», de solo lectura, donde la agente cuenta el resultado de cada paso, en su
  propio mensaje, y el detalle de los errores.

**Los datos de negocio no se guardan aquí.** Cada petición los lee en vivo de Ripley. En
Supabase solo vive lo que es del backend: las cuentas y sus perfiles, el historial de
cambios, las conversaciones con la agente, el token corporativo de cada usuario, cifrado,
los grupos de lead time con sus matrices y mallas, que no vienen de Ripley sino de un Excel,
las rutinas con su historial y sus avisos,
y la configuración de los reportes: los grupos de tiendas del reporte ST y los CDs del reporte de los CDs.

## Quién lo usa

**Un panel web**: una página HTML de un solo archivo, sin instalación, con una pestaña por
área y el chat de la agente.

**Silvana**, la agente de IA (en el panel, Nora): vive en este backend, conversa con los usuarios y consulta el
backend en su nombre, con la sesión de quien pregunta. Por defecto solo puede consultar; un
interruptor en el chat la pasa a modo editor y entonces puede ajustar capacidades, con
confirmación previa y un permiso que se apaga solo.

## Seguridad

- **Todo exige sesión** salvo iniciarla y renovarla.
- **El token corporativo de Ripley no sale del backend.** Cada usuario guarda el suyo
  cifrado; ninguna ruta lo devuelve, ni siquiera a su dueño.
- **Lo que la agente puede tocar es una lista cerrada.** Lo que no está explícitamente
  permitido, está prohibido. Las rutinas quedan fuera: las crea y las activa una persona.
- **A la API corporativa se le habla a un ritmo controlado**, por país: un tope de peticiones a
  la vez y una pausa mínima entre ellas, sin repetir lo idéntico y sin insistir con un token que
  acaba de rechazar.
- **Todo cambio queda registrado** con quién lo hizo, cómo estaban los datos antes y cómo
  quedaron. Las consultas no se registran.

## Requisitos

- Node.js 22+
- Acceso a la API corporativa de Ripley (URL base y token por país)
- Un proyecto de Supabase

## Puesta en marcha

Copia `.env.example` y quítale el sufijo `.example` al nombre. Complétalo con la URL base y
las rutas de la API de Ripley de cada país, más las tres claves de Supabase; cada variable
está documentada ahí mismo, con comentarios. El token corporativo no va en el entorno: lo
guarda cada usuario desde el panel.

Antes del primer arranque hay que crear las tablas en Supabase ejecutando, en orden, los
scripts SQL de instalación (de `01` a `09`) en su editor de consultas. En una base que ya
existía, antes el de actualizar la base existente.

```bash
npm install
npm run start:dev
```

El servidor arranca en `http://localhost:3000` por defecto. Abre el panel en el navegador
para usarlo.

## Scripts

| Script | Qué hace |
| --- | --- |
| `npm run start:dev` | Servidor en modo watch |
| `npm run build` | Compila el proyecto |
| `npm start` | Servidor con el código ya compilado (`npm run build` antes): es el arranque de Railway, con la memoria acotada |
| `npm run start:prod` | Lo mismo que `npm start` |
| `npm run lint` | Linter sobre el código |
| `npm run format` | Formatea el código |
| `npm test` | Los tests, en `test/` |

## Cómo está organizado `src/`

| Carpeta | Qué hay |
| --- | --- |
| `nucleo/` | La base: el contexto de cada petición, Supabase, el cifrado, fechas y comparación de textos. No importa de ninguna otra carpeta |
| `ripley/` | El cliente de la API corporativa (ritmo, cupo, simulacro) y la credencial de cada usuario |
| `seguridad/` | `sesion/`: login, perfil y el guard de sesión. `agente/`: lo que acota a la agente (modo editor, "Detener") |
| `auditoria/` | El registro de cambios |
| `agendas/`, `configuracion/`, `reportes/`, `simulacion/`, `lead_time/` | Las áreas de la operación |
| `agente/`, `agente-v3/` | Lo que la agente puede consultar y cambiar, y la agente: el turno de cada mensaje y sus llamadas a Gemini |
| `rutinas/`, `notificaciones/`, `chats/` | Las rutinas guardadas (hoy no corren), los avisos y las conversaciones |

## Documentación

La documentación detallada —la estructura del proyecto, todas las rutas con ejemplos, el
montaje del flujo de la agente, la autenticación y el ciclo de vida del token— se mantiene
fuera del repositorio, junto al panel y al script de instalación de Supabase. Pídesela a
quien te dé acceso al proyecto.
