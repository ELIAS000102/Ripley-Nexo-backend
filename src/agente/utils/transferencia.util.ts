import type { AgendaTransferencia } from '../../agendas/transferencia/transferencia-agendas.service.js';

/** "20026 - Ripley Fulfillment": el código delante, que es con lo que se pregunta después */
export function etiquetaDeLado(lado: { code: string | null; nombre: string } | null): string {
  if (!lado) return '(desconocido)';
  if (!lado.code) return lado.nombre;
  // Los clústeres ya se llaman "20021 - Chorrillos": no se repite el código
  return lado.nombre.startsWith(lado.code) ? lado.nombre : `${lado.code} - ${lado.nombre}`.trim();
}

/** Lo que dice cada agenda de su ruta: "ST - Clúster Chorrillos ST… → 20021 - Chorrillos" */
export function rutaDe(a: AgendaTransferencia): string {
  return `${a.typeOfService ?? '?'} - ${a.nombre} → ${etiquetaDeLado(a.destino)}`;
}
