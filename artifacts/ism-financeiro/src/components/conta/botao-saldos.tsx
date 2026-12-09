import {Eye, EyeOff} from "lucide-react";
import {Tooltip, TooltipContent, TooltipTrigger} from "@/components/ui/tooltip";
import {useSaldosVisiveis} from "./saldos-visiveis";

/**
 * Interruptor de "mostrar/ocultar saldos" no Painel de Controle.
 * O ícone mostra o estado (olho aberto = visíveis, riscado = ocultos);
 * o rótulo diz a ação do clique. Vale para o sistema inteiro.
 */
export function BotaoSaldos() {
    const saldos = useSaldosVisiveis();
    const rotulo = saldos.visivel ? "Ocultar saldos" : "Mostrar saldos";
    return (
        <Tooltip>
            <TooltipTrigger asChild>
                <button
                    type="button"
                    onClick={saldos.alternar}
                    aria-label={rotulo}
                    data-testid="botao-saldos"
                    data-visivel={saldos.visivel ? "sim" : "nao"}
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-white/10 bg-white/5 text-foreground transition-all hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary"
                >
                    {saldos.visivel
                        ? <Eye className="h-4 w-4" aria-hidden="true"/>
                        : <EyeOff className="h-4 w-4" aria-hidden="true"/>}
                </button>
            </TooltipTrigger>
            <TooltipContent>{rotulo}</TooltipContent>
        </Tooltip>
    );
}
