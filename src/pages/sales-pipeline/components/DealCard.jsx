import React, { useState, useEffect } from "react";
import { stageLabel } from "utils/stageLabels";
import Icon from "../../../components/AppIcon";
import Button from "../../../components/ui/Button";
import { useCurrency } from "../../../contexts/CurrencyContext";
import { useAuth } from "../../../contexts/AuthContext";
import { dealProductService } from "../../../services/supabaseService";
import { supabase } from "../../../lib/supabase";
import ContactReportModal from "../../../components/deals/ContactReportModal";
import { useLanguage } from "../../../i18n";
import { getDealProductSummary, getDealOrigin, getOriginLabel, getWonDealOrigin } from "../../../utils/dealGroupUtils";
import { wonInvoicedLabel } from "../../../utils/funnelWonPeriod";
// Percentages that cannot crash a render: a figure that has not arrived shows
// "—" instead of taking the page down. See utils/formatPct.js.
import { fmtPct, hasFigure } from "utils/formatPct";
import { useIsExportContact } from "utils/exportCustomers";
import ExportTag from "components/ExportTag";
import { useCustomerStrategy } from "utils/customerStrategy";
import { strategyColour } from "utils/strategyColours";
import { StrategyBadge } from "components/strategy/StrategyBadge";

// Fallback label map — kept in sync with the default seed list
const LOST_CODE_LABELS = {
  PRICE_HIGH:        "Price too high",
  PRICE_COMPETITOR:  "Competitor price",
  BUDGET_CUT:        "Budget cut",
  CREDIT_TERMS:      "Credit terms",
  LOCAL_COMPETITOR:  "Local competitor",
  IMPORT_COMPETITOR: "Import competitor",
  EXISTING_SUPPLIER: "Existing supplier",
  SPEC_MISMATCH:     "Spec mismatch",
  STOCK_DELAY:       "Stock/lead time",
  MOQ_HIGH:          "MOQ too high",
  QUALITY_CONCERN:   "Quality concern",
  PROJECT_CANCELLED: "Project cancelled",
  NO_RESPONSE:       "No response",
  DECISION_CHANGE:   "Decision changed",
  CUSTOMER_CLOSED:   "Customer closed",
  QUOTE_EXPIRED:     "Quote expired",
  LC_TERMS:          "LC terms",
  MARGIN_LOW:        "Margin too low",
  WITHDREW_OFFER:    "Withdrew offer",
  CAPACITY:          "Capacity",
};

// Lead SLA, mirroring checkExpiredLeads in utils/leadExpiryCheck.js: a deal
// sitting in 'lead' for this many days is swept into Future Orders. Duplicated
// as a constant rather than imported so the card stays presentational and the
// sweep itself is untouched.
const LEAD_SLA_DAYS = 3;
const DAY_MS = 1000 * 60 * 60 * 24;

// Same reference time the sweep uses: stage_changed_at, falling back the same way.
const leadDaysLeft = (deal) => {
  const ref = deal?.stage_changed_at || deal?.converted_at || deal?.created_at;
  if (!ref) return null;
  const elapsed = Math.floor((Date.now() - new Date(ref).getTime()) / DAY_MS);
  return LEAD_SLA_DAYS - elapsed;
};

// onDealUpdate is still accepted and still passed down by PipelineStage, but this
// card no longer calls it: the inline amount editor it drove is gone (amounts are
// changed in the deal modal, behind the reason-gated product-line panel). The prop
// stays so the interface with PipelineStage / DealsList is unchanged.
const DealCard = ({ deal, onDealUpdate, onDealClick, onMarkInvoiced, onCorrectInvoice, canCorrectInvoice, onMoveToFuture, showProductSummary = false, periodFrom }) => {
  const isLeadStage = deal?.stage === 'lead';
  // Export customer (session 22): tagged, batched with every other card.
  const isExportCustomer = useIsExportContact(deal?.contact_id || null);
  // Customer strategy (session 48): a coloured left edge + badge; nothing when not set or off.
  const { strategy: customerStrategy } = useCustomerStrategy(deal?.contact_id || null);
  const daysUntilExpiry = isLeadStage ? leadDaysLeft(deal) : null;
  const [productCount, setProductCount] = useState(0);
  const [contactCount, setContactCount] = useState(0);
  const [showLogContact, setShowLogContact] = useState(false);
  const { formatCurrency, preferredCurrency } = useCurrency();
  const { userProfile } = useAuth();
  const { t } = useLanguage();
  const canSeeMargin = userProfile?.role !== "salesman";

  // Load product count
  useEffect(() => {
    const loadProductCount = async () => {
      const { data } = await dealProductService.getDealProducts(deal.id);
      setProductCount(data?.length || 0);
    };
    loadProductCount();
  }, [deal.id]);

  // Load contact-report count for this deal.
  const loadContactCount = async () => {
    const { count } = await supabase
      .from("contact_reports")
      .select("id", { count: "exact", head: true })
      .eq("deal_id", deal.id);
    setContactCount(count || 0);
  };
  useEffect(() => { loadContactCount(); }, [deal.id]);

  // --- Utility functions ---
  const formatDate = (dateString) => {
    if (!dateString) return "—";
    const date = new Date(dateString);
    return date.toLocaleDateString("en-US", {
      month: "short",
      day: "numeric",
      year:
        date.getFullYear() !== new Date().getFullYear() ? "numeric" : undefined,
    });
  };

  const getDaysUntilClose = (closeDate) => {
    if (!closeDate) return null;
    const today = new Date();
    const close = new Date(closeDate);
    const diff = Math.ceil((close - today) / (1000 * 60 * 60 * 24));
    return diff;
  };

  // For won/lost deals, use closed_at date (or updated_at if null), otherwise use expected_close_date
  const isClosedDeal = deal?.stage === "won" || deal?.stage === "lost";
  const displayDate = isClosedDeal
    ? deal?.closed_at || deal?.updated_at
    : deal?.expected_close_date;
  const daysUntilClose = isClosedDeal
    ? null
    : getDaysUntilClose(deal?.expected_close_date);
  // Won and invoiced in different months: both dates, because the board shows
  // the deal in either month (utils/funnelWonPeriod.js). Null otherwise.
  const wonInvoiced = wonInvoicedLabel(deal);

  const getUrgencyColor = () => {
    if (isClosedDeal) return "text-gray-500";
    if (daysUntilClose < 0) return "text-orange-600";
    if (daysUntilClose <= 7) return "text-orange-600";
    if (daysUntilClose <= 30) return "text-blue-600";
    return "text-gray-500";
  };

  const handleDragStart = (e) => {
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", deal.id);
    const dragImage = e.target.cloneNode(true);
    dragImage.style.transform = "rotate(5deg)";
    dragImage.style.width = "300px";
    document.body.appendChild(dragImage);
    e.dataTransfer.setDragImage(dragImage, 150, 30);
    setTimeout(() => document.body.removeChild(dragImage), 0);
  };

  const handleDragEnd = (e) => {
    e.preventDefault();
    const allStages = document.querySelectorAll(".pipeline-stage");
    allStages.forEach((stage) => stage.classList.remove("bg-gray-50"));
  };

  // --- Handlers ---
  // --- Render ---
  return (
    <div
      className="bg-white border border-gray-200 rounded-2xl p-4 shadow-sm hover:shadow-md transition-all cursor-pointer group"
      style={customerStrategy ? { borderLeft: `5px solid ${strategyColour(customerStrategy).colour}` } : undefined}
      data-strategy={customerStrategy || undefined}
      onClick={() => onDealClick(deal)}
    >
      {/* --- Header --- */}
      <div className="flex items-start justify-between mb-2">
        <div className="flex-1 min-w-0">
          <h3 className="text-sm font-semibold text-gray-800 truncate">
            {deal?.title || t("deals.newDeal")}
          </h3>
          <p className="text-xs text-gray-500 truncate">
            {deal?.contact
              ? `${deal.contact.first_name} ${deal.contact.last_name}`
              : t("deals.selectContact")}
            {isExportCustomer && <ExportTag className="ml-1.5" />}
          </p>
          {customerStrategy && <div className="mt-0.5"><StrategyBadge strategy={customerStrategy} /></div>}
          {showProductSummary && (() => {
            const summary = getDealProductSummary(deal);
            return summary ? (
              <div className="flex items-center gap-1 mt-1">
                <Icon name="Package" size={10} className="text-gray-400 flex-shrink-0" />
                <span className="text-xs text-gray-400 truncate">{summary}</span>
              </div>
            ) : null;
          })()}
          {deal?.stage === "lost" && deal?.lost_reason_code && (
            <div className="flex items-center gap-1 mt-1 flex-wrap">
              <span className="inline-flex items-center gap-1 px-1.5 py-0.5 rounded text-[10px] font-medium bg-red-100 text-red-700">
                <Icon name="XCircle" size={9} />
                {LOST_CODE_LABELS[deal.lost_reason_code] || deal.lost_reason_code}
              </span>
              {deal?.lost_at && (
                <span className="text-[10px] text-gray-400">
                  {new Date(deal.lost_at).toLocaleDateString("en-US", { day: "numeric", month: "short", year: "numeric" })}
                </span>
              )}
            </div>
          )}
          {/* Origin badge — open deals */}
          {periodFrom && deal.stage !== 'won' && deal.stage !== 'lost' && (() => {
            const origin = getDealOrigin(deal, periodFrom);
            const label  = getOriginLabel(deal, periodFrom);
            return label ? (
              <span className={`inline-flex items-center text-xs px-1.5 py-0.5 rounded-full font-medium mt-0.5 ${
                origin === 'new' ? 'bg-green-50 text-green-600' : 'bg-amber-50 text-amber-600'
              }`}>
                {origin === 'new' ? '✦' : '↻'}{' '}{label}
              </span>
            ) : null;
          })()}
          {/* Origin badge — won deals */}
          {periodFrom && deal.stage === 'won' && (() => {
            const origin = getWonDealOrigin(deal, periodFrom);
            return (
              <span className={`inline-flex items-center text-xs px-1.5 py-0.5 rounded-full font-medium mt-0.5 ${
                origin === 'won_new' ? 'bg-blue-50 text-blue-600' : 'bg-purple-50 text-purple-600'
              }`}>
                {origin === 'won_new' ? '✦ Won new' : '↻ Won carry'}
              </span>
            );
          })()}
        </div>
      </div>

      {/* --- Amount --- display only. The amount is edited in the deal modal,
           through the reason-gated product-line panel, so a card click can't
           change a deal's value without a recorded reason. The click falls
           through to the card, which opens the deal. */}
      <div className="mb-3 flex items-center justify-between">
        <span className="text-lg font-bold text-gray-900">
          {/* Always treat the stored amount as the display currency — never
              convert by deal.currency, so a deal saved with a stray currency
              (e.g. USD) can't silently show a 3.75× exchange-converted value. */}
          {formatCurrency(deal?.amount, preferredCurrency)}
        </span>
      </div>

      {/* --- Margin Indicator --- */}
      {/* hasFigure, not `!= null`: the loose form was right here, but the
          Planning page went blank in production because a sibling screen used
          `!== null`, which passes on undefined. One helper everywhere, so
          nothing depends on spotting which operator was typed. It also
          rejects NaN, which `!= null` would render as "NaN%". */}
      {canSeeMargin && hasFigure(deal?.margin_pct) && (
        <div className="mb-2">
          <span className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-xs font-medium ${
            deal.margin_pct >= 20
              ? "bg-green-100 text-green-700"
              : deal.margin_pct >= 10
              ? "bg-amber-100 text-amber-700"
              : "bg-red-100 text-red-700"
          }`}>
            <Icon name="TrendingUp" size={10} />
            {fmtPct(deal.margin_pct)} {t("pipeline.margin")}
          </span>
        </div>
      )}

      {/* --- Lead SLA: countdown + manual escape hatch --- */}
      {/* The 3-day sweep in leadExpiryCheck.js moves an untouched lead to Future
          Orders on its own and creates NO replacement opportunity. Surfacing the
          deadline and the manual action here lets the salesman move it
          deliberately instead, which routes through the mandatory replacement. */}
      {isLeadStage && (onMoveToFuture || daysUntilExpiry !== null) && (
        <div className="flex items-center justify-between gap-2 mb-2">
          {daysUntilExpiry !== null && daysUntilExpiry >= 0 && daysUntilExpiry <= 1 ? (
            <span className="text-xs text-red-600 font-medium flex items-center gap-1">
              <Icon name="Clock" size={10} />
              Expires in {daysUntilExpiry}{daysUntilExpiry === 1 ? " day" : " days"}
            </span>
          ) : (
            <span />
          )}
          {onMoveToFuture && (
            <button
              type="button"
              data-edit onClick={(e) => { e.stopPropagation(); onMoveToFuture(deal); }}
              className="flex items-center gap-1 text-xs px-2 py-1 text-amber-600 bg-amber-50 hover:bg-amber-100 rounded-lg transition-colors border border-amber-200"
            >
              <Icon name="Calendar" size={11} />
              Move to Future
            </button>
          )}
        </div>
      )}

      {/* --- Stage & Expected Close --- */}
      <div className="flex items-center justify-between text-xs text-gray-600 mb-2">
        <div className="flex items-center space-x-1">
          <Icon name="Tag" size={12} className="text-gray-400" />
          <span className="capitalize">{stageLabel(deal?.stage, t, "unknown")}</span>
        </div>
        <div className="flex items-center space-x-1">
          <Icon name="Calendar" size={12} className="text-gray-400" />
          <span className={getUrgencyColor()} data-testid="deal-card-date">
            {wonInvoiced || formatDate(displayDate)}
            {!isClosedDeal && daysUntilClose <= 7 && daysUntilClose >= 0
              ? ` (${daysUntilClose}d)`
              : ""}
            {!isClosedDeal && daysUntilClose < 0 ? ` (${t("pipeline.overdue")})` : ""}
          </span>
        </div>
      </div>

      {/* --- Products --- */}
      {productCount > 0 && (
        <div className="mb-2 flex items-center space-x-1 px-2 py-1 bg-blue-50 rounded text-xs text-blue-700">
          <Icon name="Package" size={12} />
          <span>
            {productCount} {productCount === 1 ? t("common.product") : t("common.products")}
          </span>
        </div>
      )}

      {/* --- Owner --- */}
      <div className="flex items-center justify-between mt-3 pt-3 border-t border-gray-100">
        <div className="flex items-center space-x-2">
          <div className="w-5 h-5 rounded-full bg-primary/10 flex items-center justify-center">
            <Icon name="User" size={10} className="text-primary" />
          </div>
          <span className="text-xs text-gray-500">
            {deal?.owner?.full_name || t("tasks.unassigned")}
          </span>
        </div>
        {contactCount > 0 && (
          <span className="text-xs text-gray-400 flex items-center gap-1">
            <Icon name="FileText" size={10} />
            {contactCount} report{contactCount > 1 ? "s" : ""}
          </span>
        )}
      </div>

      {/* --- Log Contact Report (standalone, any stage) --- */}
      <button
        data-edit onClick={(e) => { e.stopPropagation(); setShowLogContact(true); }}
        className="mt-2 flex items-center justify-center gap-1.5 text-xs px-3 py-1.5 text-blue-600 hover:bg-blue-50 rounded-lg transition-colors w-full border border-blue-100"
      >
        <Icon name="Phone" size={12} />
        Log Contact Report
      </button>

      {showLogContact && (
        <div onClick={(e) => e.stopPropagation()}>
          <ContactReportModal
            deal={deal}
            nextStage={null}
            onClose={() => setShowLogContact(false)}
            onSaved={() => { setShowLogContact(false); loadContactCount(); }}
          />
        </div>
      )}

      {/* --- Invoice (Won deals only) — Achievement counts only once invoiced --- */}
      {deal?.stage === "won" && (
        deal?.is_invoiced ? (
          <div className="mt-2 space-y-1.5">
            <div className="flex items-center gap-1.5 text-xs px-3 py-1.5 bg-green-50 border border-green-200 rounded-lg text-green-700 font-medium">
              <Icon name="CheckCircle" size={12} className="flex-shrink-0" />
              <span className="truncate">Invoiced #{deal.invoice_number}</span>
            </div>
            {/* The invoice number is what a credit note is matched BY, so a
                wrong one silently costs the owner his Achieved — and once
                saved it was unreachable: this chip only printed it, the
                Mark-invoiced form is for uninvoiced deals, and the deal modal
                has no invoice field. Shown to the owner, anyone above him in
                the supervisor_id chain, and admin/director; the page decides
                (utils/teamHierarchy.js canCorrectInvoice). */}
            {onCorrectInvoice && canCorrectInvoice?.(deal) && (
              <button
                type="button"
                data-edit onClick={(e) => { e.stopPropagation(); onCorrectInvoice(deal); }}
                className="flex items-center justify-center gap-1.5 text-xs px-3 py-1.5 w-full text-amber-700 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg transition-colors"
              >
                <Icon name="PencilLine" size={11} />
                Correct invoice no.
              </button>
            )}
          </div>
        ) : (
          <button
            data-edit onClick={(e) => { e.stopPropagation(); onMarkInvoiced?.(deal); }}
            className="flex items-center gap-1.5 text-xs px-3 py-1.5 bg-green-600 text-white font-medium rounded-lg hover:bg-green-700 transition-colors w-full justify-center mt-2"
          >
            <Icon name="Receipt" size={12} />
            Mark as Invoiced
          </button>
        )
      )}
    </div>
  );
};

export default DealCard;
