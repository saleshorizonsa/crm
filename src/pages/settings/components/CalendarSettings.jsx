import React, { useState, useEffect } from "react";
import Icon from "../../../components/AppIcon";
import Button from "../../../components/ui/Button";
import { useAuth } from "../../../contexts/AuthContext";
import { meetingService } from "../../../services/meetingService";
import { useLanguage } from "../../../i18n";

const CalendarSettings = () => {
  const { user } = useAuth();
  const { t } = useLanguage();
  const [connection,    setConnection]   = useState(null);
  const [loading,       setLoading]      = useState(true);
  const [connecting,    setConnecting]   = useState(false);
  const [disconnecting, setDisconnecting]= useState(false);
  const [msg,           setMsg]          = useState(null);

  const redirectUri = `${window.location.origin}/calendar`;

  useEffect(() => {
    if (user?.id) loadConnection();
  }, [user?.id]);

  const loadConnection = async () => {
    setLoading(true);
    const { data } = await meetingService.getCalendarConnection(user.id);
    setConnection(data);
    setLoading(false);
  };

  const handleConnectOutlook = () => {
    const url = meetingService.getMicrosoftAuthUrl(redirectUri);
    if (!url) {
      setMsg({ ok: false, text: t("settings.microsoftClientIdMissing") });
      return;
    }
    window.location.href = url + "&state=outlook_calendar";
  };

  const handleDisconnect = async () => {
    if (!window.confirm(t("settings.disconnectCalendarConfirm"))) return;
    setDisconnecting(true);
    const { error } = await meetingService.disconnectCalendar(user.id);
    setDisconnecting(false);
    if (error) {
      setMsg({ ok: false, text: t("settings.disconnectCalendarFailed") + error.message });
    } else {
      setConnection(null);
      setMsg({ ok: true, text: t("settings.calendarDisconnected") });
      setTimeout(() => setMsg(null), 3000);
    }
  };

  if (loading) {
    return (
      <div className="flex items-center gap-2 py-8 text-muted-foreground">
        <Icon name="Loader2" size={16} className="animate-spin" />{t("common.loading")}
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div>
        <h3 className="text-base font-semibold text-gray-900">{t("settings.calendarIntegration")}</h3>
        <p className="text-sm text-gray-500 mt-0.5">
          {t("settings.calendarIntegrationDesc")}
        </p>
      </div>

      {msg && (
        <div className={`p-3 rounded-lg text-sm flex items-center gap-2 ${
          msg.ok ? "bg-green-50 text-green-700" : "bg-red-50 text-red-700"
        }`}>
          <Icon name={msg.ok ? "CheckCircle2" : "AlertCircle"} size={14} />
          {msg.text}
        </div>
      )}

      {/* Connected state */}
      {connection ? (
        <div className="p-4 rounded-lg border border-green-200 bg-green-50 flex items-start justify-between gap-4">
          <div className="flex items-start gap-3">
            <div className="w-9 h-9 rounded-lg bg-white border border-green-200 flex items-center justify-center flex-shrink-0">
              <Icon name={connection.provider === "google" ? "Calendar" : "Mail"} size={18} className="text-green-600" />
            </div>
            <div>
              <p className="text-sm font-semibold text-green-800 capitalize">
                {connection.provider} {t("settings.calendarConnected")}
              </p>
              {connection.email && (
                <p className="text-xs text-green-600 mt-0.5">{connection.email}</p>
              )}
              <p className="text-xs text-green-600 mt-0.5">
                {t("settings.calendarConnectedAt")} {new Date(connection.connected_at).toLocaleDateString()}
              </p>
            </div>
          </div>
          <Button
            variant="outline"
            size="sm"
            onClick={handleDisconnect}
            disabled={disconnecting}
            className="text-red-600 border-red-200 hover:bg-red-50 flex-shrink-0"
          >
            {disconnecting
              ? <Icon name="Loader2" size={13} className="animate-spin mr-1" />
              : <Icon name="Unlink" size={13} className="mr-1" />}
            {disconnecting ? t("settings.disconnecting") : t("settings.disconnect")}
          </Button>
        </div>
      ) : (
        /* Connect options */
        <div className="space-y-3">
          {/* Outlook */}
          <div className="p-4 rounded-lg border border-border flex items-start justify-between gap-4">
            <div className="flex items-start gap-3">
              <div className="w-9 h-9 rounded-lg bg-white border border-gray-200 flex items-center justify-center flex-shrink-0 shadow-sm">
                <Icon name="Mail" size={18} className="text-blue-700" />
              </div>
              <div>
                <p className="text-sm font-semibold text-gray-900">{t("settings.outlookCalendar")}</p>
                <p className="text-xs text-gray-500 mt-0.5">
                  {t("settings.outlookCalendarDesc")}
                </p>
              </div>
            </div>
            <Button size="sm" variant="outline" onClick={handleConnectOutlook} disabled={connecting} className="flex-shrink-0 gap-1.5">
              <Icon name="Link" size={13} />{t("settings.connectOutlook")}
            </Button>
          </div>
        </div>
      )}
    </div>
  );
};

export default CalendarSettings;
