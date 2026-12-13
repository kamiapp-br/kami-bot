/**
 * Ordem fixa de prioridade do failover, decidida pelo agente kami-dns:
 *
 * - primary   (VPS A): preferido;
 * - secondary (VPS B): assume quando o primary cai;
 * - backup    (local): só assume se primary e secondary caírem.
 *
 * O papel local (`INSTANCE_TYPE`) é comparado com `activeApp` publicado pelo
 * agente para saber se esta instância está no controle; o próprio primary pode
 * ficar passivo enquanto outro alvo estiver servindo.
 */
export const FAILOVER_ORDER = ['primary', 'secondary', 'backup'] as const;

export type InstanceRole = (typeof FAILOVER_ORDER)[number];

export function isInstanceRole(value: unknown): value is InstanceRole {
    return typeof value === 'string' && (FAILOVER_ORDER as readonly string[]).includes(value);
}
