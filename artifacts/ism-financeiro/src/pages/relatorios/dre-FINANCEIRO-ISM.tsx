import {tenantQueryKey} from "@/lib/tenant-query";
import { useRolarAoTopo } from "@/hooks/use-rolar-ao-topo";
import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { FOCO_VISIVEL, useParametrosUrl } from "@/components/shared/filtros";
import { PageHeader } from "@/components/shared/page-header";
import { Download, Loader2, TrendingUp, TrendingDown, AlertCircle, Scale } from "lucide-react";
import { cn } from "@/lib/utils";
import { useDinheiro, useSaldosVisiveis } from "@/components/conta/saldos-visiveis";
import { fetchApiData } from "@/lib/api-config";
import {SelectCampo} from "@/components/ui/select-campo";

const monthKey = (m: number) => String(m).padStart(2, "0");

function mesesPtLong(): string[] {
  return Array.from({ length: 12 }, (_, i) => {
    const s = new Intl.DateTimeFormat("pt-BR", { month: "long" }).format(new Date(2000, i, 1));
    return s.charAt(0).toUpperCase() + s.slice(1);
  });
}

export type DreLinhaApi = {
  codigo: string;
  descricao: string;
  valores: Record<string, string | number>;
  total: string | number;
};

export type DreResponse = {
  ano: number;
  regime: string;
  meses: string[];
  linhas: DreLinhaApi[];
};

// Linhas da DRE (API): 1 receita bruta, 2 deduções, 3 receita líquida, 4 despesas,
// 5 lucro líquido. Só Receitas e Despesas: não há custo nem margem de contribuição.
const COD_DEDUCOES = "2";
const COD_RECEITA_LIQUIDA = "3";
const COD_DESPESAS = "4";
const COD_LUCRO = "5";

function valorMes(linha: DreLinhaApi, mes: number): number {
  return Number(linha.valores[monthKey(mes)] ?? 0);
}

export default function DreGerencial() {
  const raizRef = useRolarAoTopo();
  const dinheiro = useDinheiro();
  // Com saldos ocultos, cores e ícones de resultado ficam neutros (não contam o sinal).
  const { visivel: saldosVisiveis } = useSaldosVisiveis();
  const currentYear = new Date().getFullYear();
  // Ano e regime na URL (?ano=2026&regime=caixa) para sobreviver ao F5 e ao compartilhar o link.
  const { ler, atualizar } = useParametrosUrl();
  const anoUrl = ler("ano");
  const ano = /^\d{4}$/.test(anoUrl) ? Number(anoUrl) : currentYear;
  const regime: "competencia" | "caixa" = ler("regime") === "caixa" ? "caixa" : "competencia";
  const setAno = (v: number) => atualizar({ ano: String(v) });
  const setRegime = (v: "competencia" | "caixa") => atualizar({ regime: v === "caixa" ? v : null });
  const mesesPt = useMemo(() => mesesPtLong(), []);

  const { data, isLoading, isError, error, refetch } = useQuery({
    queryKey: tenantQueryKey("relatorio-dre", ano, regime),
    queryFn: () =>
      fetchApiData<DreResponse>(`/relatorios/dre?ano=${ano}&regime=${regime}`),
  });

  const linhas = data?.linhas ?? [];
  const mesAtualRef = data?.ano === currentYear ? new Date().getMonth() + 1 : 12;

  const porCodigo = useMemo(() => {
    const m = new Map<string, DreLinhaApi>();
    for (const l of linhas) m.set(l.codigo, l);
    return m;
  }, [linhas]);

  const kpis = useMemo(() => {
    const rl = porCodigo.get(COD_RECEITA_LIQUIDA);
    const dsp = porCodigo.get(COD_DESPESAS);
    const ll = porCodigo.get(COD_LUCRO);
    // Resultado negativo (prejuízo) sempre na cor de destrutivo.
    const comCor = (label: string, value: number, cor: string) => ({
      label,
      value,
      color: !saldosVisiveis ? "text-white" : value < 0 ? "text-destructive" : cor,
    });
    return [
      comCor("Receita líquida (ano)", Number(rl?.total ?? 0), "text-teal-400"),
      // Despesas já são negativas por natureza: laranja, como na tabela.
      {
        label: "Despesas (ano)",
        value: Number(dsp?.total ?? 0),
        color: !saldosVisiveis ? "text-white" : "text-orange-300/95",
      },
      comCor("Lucro líquido (ano)", Number(ll?.total ?? 0), "text-emerald-400"),
    ];
  }, [porCodigo, saldosVisiveis]);

  const anosOpcoes = useMemo(() => {
    const out: number[] = [];
    for (let y = currentYear + 1; y >= currentYear - 8; y--) out.push(y);
    // Ano vindo da URL fora da faixa padrão continua selecionável.
    if (!out.includes(ano)) out.push(ano);
    return out.sort((a, b) => b - a);
  }, [currentYear, ano]);

  // Lucro do ano negativo (prejuízo): faixa da linha em destrutivo, não em verde.
  const lucroNegativo = Number(porCodigo.get(COD_LUCRO)?.total ?? 0) < 0;
  const fundoLucro = !saldosVisiveis ? "bg-primary/10" : lucroNegativo ? "bg-destructive/10" : "bg-emerald-500/10";

  const rowClass = (codigo: string) => {
    if (codigo === COD_LUCRO)
      return !saldosVisiveis
        ? "bg-primary/15 border-y border-primary/30 font-bold text-white"
        : lucroNegativo
          ? "bg-destructive/15 border-y border-destructive/30 font-bold text-white"
          : "bg-emerald-500/15 border-y border-emerald-500/30 font-bold text-white";
    if (codigo === COD_RECEITA_LIQUIDA)
      return "bg-primary/10 font-semibold text-white border-t border-primary/15";
    if (codigo === COD_DEDUCOES || codigo === COD_DESPESAS) return "text-white/90";
    return "text-white";
  };

  const cellClass = (codigo: string, val: number) => {
    if (!saldosVisiveis) return val === 0 ? "text-muted-foreground/40" : "text-white";
    if (codigo === COD_LUCRO) return val >= 0 ? "text-emerald-300" : "text-destructive";
    // Receita líquida negativa: cor de destrutivo.
    // Deduções e despesas já são negativas por natureza: laranja.
    if (codigo === COD_RECEITA_LIQUIDA && val < 0) return "text-destructive";
    if (val < 0) return "text-orange-300/95";
    if (val > 0) return "text-white";
    return "text-muted-foreground/40";
  };

  return (
    <div ref={raizRef} className="space-y-6">
      <PageHeader
        title="DRE Gerencial"
        description="Demonstração do resultado do exercício por mês (competência ou caixa)."
        actions={
          <div className="flex flex-wrap items-center gap-3">
            <button
              type="button"
              className="flex items-center gap-2 px-4 py-2 bg-white/5 hover:bg-white/10 border border-white/10 rounded-xl text-sm font-medium transition-all opacity-60 cursor-not-allowed"
              disabled
              title="Em breve">
              <Download className="w-4 h-4" /> Exportar XLSX
            </button>
          </div>
        }
      />

      {/* Barra padrão: período (ano) e regime à esquerda */}
      <div className="glass-panel rounded-2xl border border-white/5 px-4 py-2.5 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span id="dre-ano-rotulo" className="text-xs text-muted-foreground whitespace-nowrap">Ano</span>
          <SelectCampo
            aria-labelledby="dre-ano-rotulo"
            value={String(ano)}
            onChange={(v) => setAno(Number(v))}
            className="w-[8.5em]"
            opcoes={anosOpcoes.map((y) => ({value: String(y), label: String(y)}))}
          />
          <div className="flex gap-1 p-0.5 bg-black/20 rounded-lg border border-white/5" role="group" aria-label="Regime">
            <button
              type="button"
              aria-pressed={regime === "competencia"}
              onClick={() => setRegime("competencia")}
              className={cn(
                "px-3 py-1 rounded-md text-xs font-bold transition-colors",
                regime === "competencia" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-white",
                FOCO_VISIVEL,
              )}>
              Competência
            </button>
            <button
              type="button"
              aria-pressed={regime === "caixa"}
              onClick={() => setRegime("caixa")}
              className={cn(
                "px-3 py-1 rounded-md text-xs font-bold transition-colors",
                regime === "caixa" ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-white",
                FOCO_VISIVEL,
              )}>
              Caixa
            </button>
          </div>
        </div>
      </div>

      {regime === "caixa" && (
        <div className="bg-amber-500/10 border border-amber-500/25 rounded-xl p-3 text-sm text-amber-200/95 flex gap-2 items-start">
          <span className="font-bold shrink-0">ℹ</span>
          <span>
            Regime de caixa considera apenas lançamentos pagos ou recebidos, pela data do pagamento. Regime de competência usa a data de competência (ou o vencimento) e exclui cancelados.
          </span>
        </div>
      )}

      {isLoading ? (
        <div className="glass-panel rounded-2xl border border-white/10 p-16 flex flex-col items-center gap-3 text-muted-foreground">
          <Loader2 className="w-10 h-10 animate-spin text-primary" />
          <p className="text-sm">Carregando DRE…</p>
        </div>
      ) : isError ? (
        <div className="glass-panel rounded-2xl border border-destructive/30 p-8 flex flex-col items-center gap-2 text-center">
          <AlertCircle className="w-10 h-10 text-destructive" />
          <p className="text-sm text-white font-medium">Não foi possível carregar o relatório.</p>
          <p className="text-xs text-muted-foreground">{error instanceof Error ? error.message : "Erro desconhecido"}</p>
          <button type="button" onClick={() => void refetch()} className="mt-2 text-xs text-primary underline">
            Tentar novamente
          </button>
        </div>
      ) : linhas.length === 0 ? (
        <div className="glass-panel rounded-2xl border border-white/10 p-10 text-center text-muted-foreground text-sm">
          Nenhuma linha retornada para {ano}.
        </div>
      ) : (
        <>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            {kpis.map((item) => (
              <div key={item.label} className="glass-panel rounded-2xl p-4 border border-white/10">
                <div className="flex items-center gap-2 mb-1">
                  {!saldosVisiveis ? (
                    <Scale className="w-4 h-4 text-muted-foreground" />
                  ) : item.value < 0 ? (
                    <TrendingDown className={cn("w-4 h-4", item.color)} />
                  ) : (
                    <TrendingUp className={cn("w-4 h-4", item.color)} />
                  )}
                  <p className="text-xs text-muted-foreground">{item.label}</p>
                </div>
                <p className={cn("text-xl font-bold tabular-nums", item.color)}>{dinheiro(item.value)}</p>
              </div>
            ))}
          </div>

          <div className="glass-panel rounded-2xl overflow-hidden border border-white/10">
            <div className="px-4 py-3 border-b border-white/10 bg-black/20 flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs text-muted-foreground">
                Exercício <span className="text-white font-semibold">{data?.ano ?? ano}</span>
                {" · "}
                <span className="text-white font-semibold">
                  {(data?.regime ?? regime) === "caixa" ? "Regime de caixa" : "Regime de competência"}
                </span>
              </p>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm min-w-[1100px]">
                <thead>
                  <tr className="bg-white/5 border-b border-white/10">
                    <th className="px-4 py-3 text-left font-medium text-muted-foreground sticky left-0 bg-[#121417]/95 backdrop-blur-sm z-10 min-w-[260px] border-r border-white/5">
                      Linha DRE
                    </th>
                    {mesesPt.map((nome, i) => {
                      const m = i + 1;
                      const futuro = data?.ano === currentYear && m > mesAtualRef;
                      return (
                        <th
                          key={nome}
                          title={nome}
                          className={cn(
                            "px-1.5 py-3 text-right font-medium text-[10px] leading-tight min-w-[76px] max-w-[90px]",
                            futuro ? "text-muted-foreground/35" : "text-muted-foreground",
                          )}>
                          {nome}
                        </th>
                      );
                    })}
                    <th className="px-3 py-3 text-right font-bold text-primary min-w-[100px] sticky right-0 bg-[#121417]/95 backdrop-blur-sm border-l border-white/5">
                      Total
                    </th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-white/5">
                  {linhas.map((linha) => (
                    <tr key={linha.codigo} className={cn("hover:bg-white/[0.02]", rowClass(linha.codigo))}>
                      <td
                        className={cn(
                          "px-4 py-2.5 sticky left-0 z-[1] border-r border-white/5 backdrop-blur-sm",
                          linha.codigo === COD_LUCRO ? fundoLucro : "bg-[#121417]/90",
                        )}>
                        <span className={cn(linha.codigo === COD_LUCRO && "text-base")}>{linha.descricao}</span>
                      </td>
                      {mesesPt.map((_, i) => {
                        const m = i + 1;
                        const v = valorMes(linha, m);
                        const futuro = data?.ano === currentYear && m > mesAtualRef;
                        return (
                          <td
                            key={m}
                            className={cn(
                              "px-2 py-2.5 text-right tabular-nums whitespace-nowrap text-xs",
                              cellClass(linha.codigo, v),
                              futuro && "opacity-40",
                            )}>
                            {v !== 0 ? dinheiro(v) : "—"}
                          </td>
                        );
                      })}
                      <td
                        className={cn(
                          "px-3 py-2.5 text-right font-bold tabular-nums whitespace-nowrap text-xs sticky right-0 border-l border-white/5 backdrop-blur-sm",
                          cellClass(linha.codigo, Number(linha.total)),
                          linha.codigo === COD_LUCRO ? fundoLucro : "bg-[#121417]/90",
                        )}>
                        {Number(linha.total) !== 0 ? dinheiro(Number(linha.total)) : "—"}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        </>
      )}
    </div>
  );
}
