import { useQuery } from "@tanstack/react-query";
import { useAtomValue } from "jotai";
import { useState } from "react";
import { useTranslation } from "react-i18next";
import { Alert, RefreshControl, ScrollView, View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";
import { Button } from "@/components/Button";
import { Text } from "@/components/common/Text";
import { Loader } from "@/components/Loader";
import { apiAtom } from "@/providers/JellyfinProvider";
import { frogfinBrokerUrl } from "@/utils/frogfin/broker";
import {
  decideSignup,
  listWaitingSignups,
  type WaitingSignup,
} from "@/utils/frogfin/signup";

/**
 * Frogfin fork: account requests waiting for an admin, with approve and deny.
 * The same decisions can be made from the ntfy notification; this page is for
 * the ones that were missed. The broker checks the Jellyfin token is an admin's.
 */
export const FrogfinAccountRequests: React.FC = () => {
  const { t } = useTranslation();
  const insets = useSafeAreaInsets();
  const api = useAtomValue(apiAtom);
  const brokerUrl = frogfinBrokerUrl(api?.basePath);
  const token = api?.accessToken ?? "";
  const [deciding, setDeciding] = useState<number | null>(null);

  const query = useQuery({
    queryKey: ["frogfin", "signups", brokerUrl],
    queryFn: () => listWaitingSignups(brokerUrl, token),
    enabled: !!token,
    // Names and notes of people asking in: never kept on the device
    gcTime: 0,
    staleTime: 0,
  });

  const decide = async (
    signup: WaitingSignup,
    decision: "approve" | "deny",
  ) => {
    setDeciding(signup.id);
    try {
      await decideSignup(brokerUrl, token, signup.id, decision);
      await query.refetch();
    } catch (e) {
      Alert.alert(
        t("frogfin_signup.error_title"),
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

  const signups = query.data ?? [];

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
      <View className='p-4 flex flex-col' style={{ gap: 12 }}>
        {query.isError && (
          <Text className='text-red-500'>
            {t("frogfin_requests.load_failed", {
              message: (query.error as Error)?.message ?? "",
            })}
          </Text>
        )}
        {!query.isError && signups.length === 0 && (
          <Text className='text-neutral-500 text-center mt-8'>
            {t("frogfin_requests.empty")}
          </Text>
        )}
        {signups.map((signup) => (
          <View
            key={signup.id}
            testID={`signup-${signup.id}`}
            className='bg-neutral-900 rounded-xl p-4'
            style={{ gap: 8 }}
          >
            <Text className='text-lg font-bold'>{signup.username}</Text>
            {!!signup.displayName && (
              <Text className='text-neutral-300'>{signup.displayName}</Text>
            )}
            {!!signup.note && (
              <Text className='text-neutral-400'>{signup.note}</Text>
            )}
            <Text className='text-xs text-neutral-500'>
              {new Date(signup.createdAt).toLocaleString()}
            </Text>
            <View className='flex flex-row' style={{ gap: 8 }}>
              <Button
                testID={`signup-${signup.id}-approve`}
                className='flex-1'
                loading={deciding === signup.id}
                disabled={deciding !== null}
                onPress={() => decide(signup, "approve")}
              >
                {t("frogfin_requests.approve")}
              </Button>
              <Button
                testID={`signup-${signup.id}-deny`}
                className='flex-1'
                color='black'
                disabled={deciding !== null}
                onPress={() => decide(signup, "deny")}
              >
                {t("frogfin_requests.deny")}
              </Button>
            </View>
          </View>
        ))}
      </View>
    </ScrollView>
  );
};
