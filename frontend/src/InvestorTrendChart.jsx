import { useEffect, useMemo, useRef, useState } from "react";
import { ColorType, createChart, LineSeries } from "lightweight-charts";
import { cumulativeFlow } from "./investorTrendData.mjs";

const investors = [
  { key: "individual", label: "개인", color: "#22c55e" },
  { key: "foreigner", label: "외국인", color: "#ef5350" },
  { key: "institution", label: "기관", color: "#3b82f6" },
  { key: "pensionFund", label: "연기금 등", color: "#a78bfa" },
];
const formatValue = (value) => {
  if (value === undefined) return "—";
  const scale = Math.abs(value) >= 1e12 ? 1e12 : 1e8;
  const suffix = scale === 1e12 ? "조원" : "억원";
  return `${value > 0 ? "+" : ""}${(value / scale).toLocaleString("ko-KR", { maximumFractionDigits: 2 })}${suffix}`;
};

export default function InvestorTrendChart({ market }) {
  const container = useRef(null);
  const [visible, setVisible] = useState({ individual: true, foreigner: true, institution: true, pensionFund: true });
  const [selected, setSelected] = useState(null);
  const series = useMemo(() => investors.map((investor) => ({ ...investor,
    points: cumulativeFlow(market.series[investor.key] || [], "netAmount") })), [market]);
  const hasData = series.some((item) => item.points.length);
  useEffect(() => {
    setSelected(null);
    if (!hasData || !container.current) return;
    const element = container.current;
    const chart = createChart(element, {
      autoSize: true, height: 360,
      layout: { background: { type: ColorType.Solid, color: "transparent" }, fontFamily: "inherit", fontSize: 12, attributionLogo: true },
      localization: { locale: "ko-KR", priceFormatter: (value) => formatValue(value) },
      rightPriceScale: { borderVisible: false, scaleMargins: { top: 0.15, bottom: 0.15 } },
      timeScale: { borderVisible: false, rightOffset: 1, fixLeftEdge: true, fixRightEdge: true },
      handleScroll: { vertTouchDrag: false },
    });
    const lines = series.map((item) => {
      const line = chart.addSeries(LineSeries, { color: item.color, lineWidth: item.key === "pensionFund" ? 2 : 3, lineStyle: item.key === "pensionFund" ? 2 : 0, visible: visible[item.key],
        priceLineVisible: false, lastValueVisible: false, priceFormat: { type: "custom", formatter: (value) => formatValue(value), minMove: 1 } });
      line.setData(item.points);
      return line;
    });
    lines[0].createPriceLine({ price: 0, color: "#94a3b8", lineWidth: 1, lineStyle: 2, axisLabelVisible: false });
    chart.timeScale().fitContent();
    const updateTheme = () => {
      const styles = getComputedStyle(element);
      chart.applyOptions({ layout: { textColor: styles.getPropertyValue("--muted").trim() || "#64748b" },
        grid: { vertLines: { visible: false }, horzLines: { color: styles.getPropertyValue("--line").trim() || "#e2e8f0", style: 1 } } });
    };
    updateTheme();
    const observer = new MutationObserver(updateTheme);
    for (const target of [document.documentElement, document.body]) observer.observe(target, { attributes: true, attributeFilter: ["data-theme", "class", "style"] });
    const select = (event) => setSelected(event.time ? { date: String(event.time), values: lines.map((line) => event.seriesData.get(line)?.value) } : null);
    chart.subscribeCrosshairMove(select);
    chart.subscribeClick(select);
    return () => { observer.disconnect(); chart.remove(); };
  }, [series, hasData, visible]);
  return <article className="investorTrendCard cumulativeFlowCard">
    <div className="panelHeader">
      <div><p className="sectionEyebrow">{market.market} · Cumulative flow</p><h2>{market.name} 주체별 누적 순매수</h2></div>
      <span className="marketFlowUnit">단위: 원 · KRX 전체</span>
    </div>
    <p className="indexCandleHint">선택 기간의 일별 순매수를 합산합니다 · 양수는 순매수, 음수는 순매도</p>
    <div className="flowCumulativeSummary flowCumulativeSummary-market">
      {series.map((item, index) => <div key={item.key} className="flowCumulativeStat" style={{ "--flow-color": item.color }}>
        <label><input type="checkbox" checked={visible[item.key]} onChange={() => setVisible((current) => ({ ...current, [item.key]: !current[item.key] }))} /><i />{item.label}</label>
        <strong>{formatValue(selected ? selected.values[index] : item.points.at(-1)?.value)}</strong>
        <span>{selected?.date || item.points.at(-1)?.time || "데이터 없음"} 기준 누적</span>
      </div>)}
    </div>
    {hasData ? <div ref={container} className="flowCumulativeChart" role="img" aria-label={`${market.name} 개인 초록, 외국인 빨강, 기관 파랑, 연기금 보라 누적 순매수 금액 차트`} /> : <div className="emptyState">선택한 기간의 매매대금 데이터가 없습니다.</div>}
    <p className="indexCandleHint">{market.startDate && market.endDate ? `${market.startDate} ~ ${market.endDate} · ${market.tradingDays}거래일 · ` : ""}연기금 등은 기관 합계에 포함됩니다.<br />
      순매수 누적은 보유량이 아닙니다 · 당일은 잠정치 · 드래그로 이동, 스크롤로 확대</p>
    {market.updatedAt ? <p className="indexCandleHint">데이터 갱신 {new Date(market.updatedAt).toLocaleString("ko-KR", { timeZone: "Asia/Seoul" })} (한국시간)</p> : null}
    <a className="indexChartAttribution" href="https://www.tradingview.com/" target="_blank" rel="noreferrer">TradingView Lightweight Charts™ · Copyright (с) 2025 TradingView, Inc.</a>
  </article>;
}
