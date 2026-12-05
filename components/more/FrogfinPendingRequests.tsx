import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, RefreshControl, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/components/Button";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";
import { RequestCard } from "@/components/seerr/discover/RequestCard";
import { useSeerr } from "@/hooks/useSeerr";
import { useSeerrPendingRequests } from "@/hooks/useSeerrDiscoverData";
import type { MediaRequest } from "@/utils/seerr/types";

/**
 * Frogfin fork: everything friends asked for that waits for approval, as on
 * Frogshelf's requests page. Seerr gives new users no auto-approve, so their
 * requests stay pending, and nothing reaches Radarr or Sonarr, until approved
 * here. Tapping a card opens the title, as in Discover.
 */
export const FrogfinPendingRequests: React.FC = () => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const { seerrApi, refreshAfterRequest } = useSeerr();
  const query = useSeerrPendingRequests();
  const [deciding, setDeciding] = useState<number | null>(null);

  const decide = async (
    request: MediaRequest,
    decision: "approve" | "decline",
  ) => {
    if (!seerrApi) return;
    setDeciding(request.id);
    try {
      if (decision === "approve") await seerrApi.approveRequest(request.id);
      else await seerrApi.declineRequest(request.id);
      void refreshAfterRequest(
        request.media?.tmdbId
          ? {
              mediaType: request.media.mediaType,
              mediaId: request.media.tmdbId,
            }
          : undefined,
      );
      await query.refetch();
    } catch (e) {
      Alert.alert(
        t(
          decision === "approve"
            ? "seerr.toasts.failed_to_approve_request"
            : "seerr.toasts.failed_to_decline_request",
        ),
        e instanceof Error ? e.message : String(e),
      );
    } finally {
      setDeciding(null);
    }
  };

  if (query.isLoading) {
    return (
      <View className='justify-center items-center h-full'>
        <Loader />
      </View>
    );
  }

  const requests = query.data?.results ?? [];

  return (
    <ScrollView
      contentInsetAdjustmentBehavior='automatic'
      contentContainerStyle={{
        paddingLeft: insets.left,
        paddingRight: insets.right,
        flexGrow: 1,
      }}
      refreshControl={
        <RefreshControl
          refreshing={query.isRefetching}
          onRefresh={() => void query.refetch()}
        />
      }
    >
      <View className='p-4 items-center' style={{ gap: 20 }}>
        {!seerrApi && (
          <Text className='text-neutral-500 text-center mt-8'>
            {t("frogfin_pending.no_seerr")}
          </Text>
        )}
        {query.isError && (
          <Text className='text-red-500'>
            {t("frogfin_requests.load_failed", {
              message: (query.error as Error)?.message ?? "",
            })}
          </Text>
        )}
        {seerrApi && !query.isError && requests.length === 0 && (
          <Text className='text-neutral-500 text-center mt-8'>
            {t("frogfin_pending.empty")}
          </Text>
        )}
        {requests.map((request) => (
          <View key={request.id} testID={`pending-${request.id}`}>
            <RequestCard request={request} />
            <View className='flex flex-row mt-2' style={{ gap: 8 }}>
              <Button
                testID={`pending-${request.id}-approve`}
                className='flex-1'
                loading={deciding === request.id}
                disabled={deciding !== null}
                onPress={() => decide(request, "approve")}
              >
                {t("seerr.approve")}
              </Button>
              <Button
                testID={`pending-${request.id}-decline`}
                className='flex-1'
                color='black'
                disabled={deciding !== null}
                onPress={() => decide(request, "decline")}
              >
                {t("seerr.decline")}
              </Button>
            </View>
          </View>
        ))}
      </View>
    </ScrollView>
  );
};
