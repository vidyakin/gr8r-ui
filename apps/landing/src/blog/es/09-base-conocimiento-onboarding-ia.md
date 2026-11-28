---
slug: base-conocimiento-onboarding-ia
title: "Base de conocimiento con IA para onboarding y formación de empleados"
seoTitle: "Base de conocimiento con IA para onboarding de personal"
description: "Organiza el onboarding en Documentos de FutureERP: carpetas por departamento, videos de hasta 500 MB, checklists, permisos por área y búsqueda IA (RAG)."
industry: "Operaciones y RRHH"
date: "2026-11-29"
readTime: "6 min"
order: 9
modules: ["Documentos", "Nómina y Turnos", "Almacén", "Producción"]
---

Cuando entra un nuevo ejecutivo de ventas, almacenista o supervisor de planta, el patrón suele repetirse: durante los primeros dos meses, el recién llegado interrumpe a su jefe o a compañeros senior cada media hora. Los videos explicativos están perdidos en chats de Telegram, los manuales viven en el Google Drive personal de un exgerente y los reglamentos en Word quedaron obsoletos hace meses.

Con el módulo [Documentos](/es/modules/docs/) de FutureERP, la base de conocimiento y el archivo documental están integrados directamente en el ERP, con carpetas por departamento, reproductor de video y **búsqueda con IA (RAG)** sobre tus propios procedimientos.

## Por qué el onboarding consume el tiempo de los líderes

- **Preguntas repetitivas.** *"¿Qué estado pongo si el cliente pagó un anticipo?"*, *"¿Cómo registro una devolución?"*, *"¿Dónde está la plantilla de entrega?"* — los responsables de área pierden hasta un 30–40 % de su semana respondiendo dudas ya documentadas.
- **Materiales dispersos.** Grabaciones de pantalla en mensajería, PDFs en carpetas compartidas y listas de verificación en hojas de cálculo. Nadie sabe cuál es la versión vigente.
- **Falta de segmentación por departamento.** O todo está abierto en una carpeta general, o se evita subir información sensible por falta de control de acceso granular.

## Cómo estructurar la formación en Documentos de FutureERP

### 1. Árbol de carpetas por departamentos y roles

Organiza la base de conocimiento según la estructura real de la empresa: árbol de carpetas a la izquierda y subcarpetas y guías en el área principal:

- **`Ventas`** — guiones de llamada, flujo del [CRM](/es/modules/crm/), políticas de descuentos y plantillas de cotización.
- **`Almacén`** — recepción por lotes, conteos cíclicos, guías de despacho y gestión de devoluciones.
- **`Producción`** — lanzamiento de órdenes en [planta](/es/modules/production/), lectura de listas de materiales, registro de mermas y turnos.
- **`Bienvenida`** — checklist de la primera semana, horarios de turno y políticas internas.

### 2. Videos de formación de hasta 500 MB integrados

Sube tutoriales en video y recorridos de maquinaria directamente a la carpeta correspondiente, sin depender de enlaces externos. El reproductor integrado admite archivos de **hasta 500 MB** con avance fluido para que el empleado vea la guía paso a paso junto al manual escrito.

### 3. Guías y checklists en editor estilo Notion

Redacta y actualiza procedimientos en el editor WYSIWYG integrado (basado en TipTap) con comandos `/`:

- encabezados claros y pasos numerados;
- checklists interactivos de adaptación (por ejemplo, *"Plan de los primeros 14 días"*);
- tablas con matrices de responsabilidad y ejemplos de llenado.

Cualquier ajuste se refleja al instante, evitando el caos de `Manual_Final_v3_nuevo.docx`.

### 4. Permisos granulares por departamento

Cada carpeta define su nivel de visibilidad, aplicado directamente a nivel de base de datos (RLS):

- **Todo el workspace** — normas generales de la empresa y bienvenida.
- **Departamentos seleccionados** (con herencia a subdepartamentos) — las políticas de precios solo para Ventas; las fichas técnicas solo para Producción.
- **Carpeta privada** — borradores de dirección o notas de RRHH (el administrador mantiene visibilidad global).

### 5. Búsqueda IA (RAG): respuestas exactas con enlace al manual

En lugar de interrumpir a un supervisor, el nuevo empleado escribe su duda en lenguaje natural:

> *"¿Cómo registrar una devolución de cliente?"*

La búsqueda híbrida con IA (RAG) analiza todas las notas, PDF, DOCX y hojas de cálculo **a las que el usuario tiene permiso de acceso**, redacta una respuesta paso a paso y añade **enlaces directos al reglamento y página exactos**.

## Comparativa: antes y después de Documentos en FutureERP

| Etapa del onboarding | Antes (Chats + Drive) | En FutureERP (Documentos + Búsqueda IA) |
| :--- | :--- | :--- |
| **Resolver dudas** | Interrupciones constantes al responsable | Búsqueda IA (RAG) con respuesta inmediata y citas al manual |
| **Formación en video** | Enlaces perdidos en mensajería | Reproductor integrado hasta 500 MB dentro de cada carpeta |
| **Vigencia de guías** | Copias desactualizadas en Word | Editor único en vivo con checklists y tablas |
| **Control de acceso** | Carpetas abiertas sin segmentación | Permisos por departamento (`workspace` / `departments` / `private`) con RLS |

¿Quieres centralizar los procedimientos y videos de tu equipo? [Solicita una demo de FutureERP](/es/#request) y prueba la búsqueda IA con tus propios documentos.
