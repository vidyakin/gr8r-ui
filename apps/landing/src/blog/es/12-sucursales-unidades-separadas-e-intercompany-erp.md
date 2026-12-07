---
slug: sucursales-unidades-separadas-e-intercompany-erp
title: "Sucursales, unidades separadas e Intercompany en FutureERP: crece sin complicar la interfaz"
seoTitle: "Contabilidad por sucursales (centros de coste), filiales e Intercompany en ERP"
description: "Cómo gestionar en un solo ERP sucursales y centros de coste, unidades fiscales separadas bajo una matriz e Intercompany con consolidación sin operaciones intragrupo — manteniéndolo todo oculto para empresas sencillas."
keywords:
  - "ERP multisucursal"
  - "contabilidad por centros de coste"
  - "transferencias intercompany ERP"
  - "consolidación sin operaciones intragrupo"
  - "ERP multiempresa"
  - "sucursales y filiales ERP"
industry: "Gestión y Finanzas"
date: "2026-12-07"
readTime: "5 min"
order: 12
modules: ["Núcleo", "Finanzas", "Comercio", "Analítica (OLAP)"]
---

Toda empresa comercial o industrial en crecimiento llega tarde o temprano a los mismos tres retos: **ver el beneficio y el flujo de caja por sucursal**, **emitir documentos fiscales desde delegaciones separadas bajo una misma sociedad** y **traspasar mercancía entre empresas del grupo sin duplicar los ingresos consolidados**.

En la mayoría de los ERP corporativos esto implica decenas de campos obligatorios desde el primer día. En FutureERP hemos separado los ejes de gestión y fiscal — y hemos hecho que cada módulo avanzado sea **opcional por defecto**.

## 1. Eje de gestión: sucursales y departamentos (centros de coste)

En **Configuración → Departamentos** hay un interruptor **«Contabilidad por departamentos y sucursales»** (desactivado por defecto). Mientras está desactivado, los documentos y almacenes siguen completamente limpios.

Al activarlo:
- Cada nodo del organigrama admite **código**, marca de **Sucursal / Centro de coste** y **organización predeterminada**.
- Almacenes, cajas, centros de trabajo, documentos y pagos incorporan el campo **Departamento / Sucursal** con autorrelleno (*almacén → caja → centro de trabajo → departamento del responsable*).
- El informe de **Flujo de caja** añade agrupación por departamento, y **Analítica OLAP** activa la dimensión **Departamento** y vistas predefinidas por sucursal.
- Los puestos con alcance **Departamento** limitan automáticamente el acceso al árbol de la sucursal del usuario en documentos, pagos, flujo de caja y OLAP.

## 2. Eje fiscal: unidades separadas bajo una matriz

En **Configuración → Organizaciones**, cualquier sociedad matriz dispone del botón **+ Unidad separada**, mostrándose en árbol matriz → filiales:
- **NIF/CIF, registro mercantil y régimen fiscal** se heredan de la matriz y se sincronizan automáticamente.
- **Código fiscal local, dirección real de expedición, prefijo de numeración** (p. ej. `BCN-FAC-2026-00001`), firmantes, cuentas bancarias y cajas son independientes en cada unidad.
- Los documentos impresos distinguen automáticamente al **Vendedor** (matriz) del **Remitente** (dirección real de la unidad separada).
- **Analítica OLAP** añade automáticamente la dimensión **Organización matriz** en cuanto existe alguna unidad separada.

## 3. Grupo de empresas: Intercompany y consolidación

Cuando el espacio de trabajo cuenta con **2 o más sociedades matrices**, aparece el panel opcional **Intercompany** en **Configuración → Organizaciones**:
- **Registro de propiedad de stock por organización** en paralelo al stock físico del almacén.
- **Reglas de transferencia** por par *Vendedor → Comprador*: a coste, coste + % de margen o manual.
- **Documento de transferencia Intercompany** que traspasa la propiedad entre sociedades (y mueve stock físico si cambian los almacenes), genera facturas/albaranes y registra saldos entre sociedades del grupo.
- **Asistente de cierre de déficits en un clic**: detecta ventas realizadas por una sociedad con stock de otra y crea borradores de transferencia automáticamente.
- **Consolidación (sin operaciones intragrupo)** activada por defecto en OLAP y Flujo de caja, eliminando traspasos y pagos internos para mostrar los ingresos y el margen reales del grupo.
