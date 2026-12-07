---
slug: analitica-olap-tablas-dinamicas-erp
title: "Analítica OLAP en FutureERP: tablas dinámicas al vuelo y drill-down hasta el documento"
seoTitle: "Analítica OLAP y tablas dinámicas en ERP: ventas, flujo de caja y producción"
description: "Descubre el constructor OLAP integrado en FutureERP: cubos de ventas, finanzas (flujo de caja) y producción, jerarquías configurables al vuelo, drill-down a documentos origen y exportación a Excel."
keywords:
  - "analítica OLAP ERP"
  - "tablas dinámicas ERP"
  - "análisis de margen y ventas"
  - "informe dinámico de flujo de caja"
  - "costes de producción ERP"
  - "drill-down a documentos"
industry: "Analítica y BI"
date: "2026-12-07"
readTime: "5 min"
order: 11
modules: ["Analítica (OLAP)", "Comercio", "Finanzas", "Producción"]
---

El control de gestión suele atascarse siempre en el mismo punto: dirección pide ver el **«margen bruto por categoría y comercial del último trimestre»** o la **«evolución mensual de gastos por partida»**, mientras que los informes fijos solo agrupan por un único campo. El equipo acaba exportando tablas a Excel cada semana para reconstruir tablas dinámicas a mano.

FutureERP incorpora ahora el módulo integrado **Analítica (OLAP)** (**Datos → Analítica**). Sin instalar un servidor de BI externo, puedes cruzar datos de **Ventas y margen**, **Finanzas y flujo de caja** y **Producción** al vuelo, reordenar jerarquías en un clic, bajar desde cualquier celda hasta los documentos originales y exportar a Excel.

## Cubo «Ventas y margen»: ingresos, coste y beneficio en cualquier cruce

El cubo de ventas agrega los albaranes y facturas contabilizados descontando las devoluciones de clientes, tomando el coste real (COGS) directamente de los movimientos de almacén.

- **Filas (hasta 4 niveles de jerarquía):** Categoría, Producto, Cliente, Comercial, Almacén, Organización, Tipo de documento o Período. Cambia el orden de los niveles al instante con las flechas `<` / `>` de cada etiqueta.
- **Columnas (hasta 2 niveles):** Mes, Trimestre, Año, Día o cualquier otra dimensión, con botón **Transponer** para intercambiar filas y columnas en un clic.
- **Métricas:** Ingresos, Cantidad, Descuento, Nº de documentos, Ticket medio y — protegidas por rol para administradores y propietarios — **Coste (COGS)**, **Beneficio bruto** y **Margen %**.

![Tabla dinámica OLAP de ventas y beneficio bruto en FutureERP](/blog/olap/sales-pivot.png)

Incluye vistas predefinidas (*Categorías × Meses*, *Comerciales × Beneficio*, *Clientes × Trimestres*, *Almacenes × Categorías*) y un selector rápido de **Período** (Mes actual/anterior, Trimestre, Año).

## Drill-down instantáneo sin perder tu informe

Al detectar una cifra llamativa en una tabla resumen, ya no hace falta buscar manualmente qué facturas o pagos la componen.

Cada celda con valor (y cada total de fila) es clicable y abre una ventana modal amplia de **desglose (drill-down)** sobre el informe:
- muestra la lista exacta de documentos y líneas origen (fecha, número, producto/partida, contraparte, cantidad, importe y coste);
- mantiene tu tabla OLAP intacta en segundo plano al cerrar la ventana;
- permite abrir la ficha completa de cualquier documento en una nueva pestaña.

![Ventana modal de drill-down con los documentos origen de una celda](/blog/olap/drilldown-modal.png)

## Cubo «Finanzas y flujo de caja»: entradas, salidas y flujo neto

Cambia al cubo **Finanzas y flujo de caja** para analizar todos los movimientos de banco, caja y anticipos:
- **Dimensiones:** Tipo de actividad (operativa, inversión, financiación), Partida de flujo de caja, Partida de coste, Dirección (entrada/salida), Tipo de cuenta (banco, caja, empleado), Cuenta concreta, Contraparte, Organización, Obra/Proyecto y Proyecto de inversión.
- **Métricas:** Entradas, Salidas, Flujo neto (con valores negativos resaltados) y Nº de operaciones.

![Análisis OLAP de flujo de caja por partidas y meses](/blog/olap/finance-pivot.png)

## Cubo «Producción»: fabricación, mermas y coste unitario real

El cubo **Producción** analiza las órdenes y partes de fabricación contabilizados por centro de trabajo, artículo, etapa, almacén y tipo de merma, calculando **Producción conforme**, **Total fabricado**, **Merma (ud. y %)**, **Coste real**, **Coste unitario**, **Coste planificado**, **Costes de turno**, **Indirectos de cierre** y **Coste de merma**.

## Control de acceso, planes y exportación

- **Módulo premium por tarifa:** `analytics` se activa o desactiva por plan o como complemento.
- **Seguridad garantizada:** aislamiento multitenant y respeto estricto a los permisos de visibilidad de costes y campos sensibles.
- **Exportación a Excel (XLSX)** en un clic desde cualquier vista configurada.
