import type { BaseItemDto } from "@jellyfin/sdk/lib/generated-client";
import { fireEvent, render } from "@testing-library/react-native";
import { StyleSheet } from "react-native";
import type { TestInstance } from "test-renderer";
import {
  LIVE_TV_GUIDE_HOUR_WIDTH as HOUR,
  LIVE_TV_GUIDE_PINNED_TITLE_MIN_WIDTH,
} from "@/constants/LiveTVGuide";
import { LiveTVGuideRow } from "./LiveTVGuideRow";

// Stands in for the touchable with a View that keeps its style, so the tests
// see the box the touchable itself measures.
jest.mock("../common/TouchableItemRouter", () => {
  const { View: MockView } = jest.requireActual("react-native");
  return {
    TouchableItemRouter: ({
      children,
      style,
    }: {
      children: React.ReactNode;
      style?: unknown;
    }) => (
      <MockView testID='program-touchable' style={style}>
        {children}
      </MockView>
    ),
  };
});

const channel = { Id: "channel-1" } as BaseItemDto;
// The hour the guide's header starts at.
const GUIDE_START = new Date("2026-01-01T20:00:00Z").getTime();

const program = (name: string, start: string, end: string): BaseItemDto => ({
  Id: name,
  Name: name,
  ChannelId: "channel-1",
  StartDate: `2026-01-01T${start}:00Z`,
  EndDate: `2026-01-01T${end}:00Z`,
});

const styleOf = (node: TestInstance) => StyleSheet.flatten(node.props.style);

/** The program cells drawn, left to right: where each starts and its width. */
const cellsOf = (root: TestInstance | null) =>
  root!
    .queryAll((node) => styleOf(node)?.position === "absolute")
    .map((node) => ({ left: styleOf(node).left, width: styleOf(node).width }));

/** How far each title has moved into its program, cell by cell. */
const titleOffsetsOf = (root: TestInstance | null) =>
  root!
    .queryAll((node) => styleOf(node)?.marginLeft !== undefined)
    .map((node) => styleOf(node).marginLeft);

const renderRow = (programs: BaseItemDto[], scrollX = 0) =>
  render(
    <LiveTVGuideRow
      channel={channel}
      programs={programs}
      startTime={GUIDE_START}
      scrollX={scrollX}
    />,
  );

describe("LiveTVGuideRow", () => {
  // The header starts at the current hour, and the rows were summed from
  // their first program: one that began earlier was drawn under the current
  // hour, every later one came late, and a gap pulled the rest earlier.
  test("places each program at its start, from the guide's first hour", async () => {
    const { root } = await renderRow([
      program("Running", "19:00", "21:00"),
      program("Next", "21:00", "21:30"),
      program("After a gap", "22:00", "23:00"),
    ]);

    expect(cellsOf(root)).toEqual([
      { left: 0, width: HOUR },
      { left: HOUR, width: HOUR / 2 },
      { left: 2 * HOUR, width: HOUR },
    ]);
  });

  // The touchable wrapped an absolutely placed child and measured 0x0 itself:
  // a still (adb) tap opened the program, but a finger's slightest movement
  // counted as leaving the touchable and cancelled every real tap.
  test("gives the touchable itself the program's box", async () => {
    const { getAllByTestId } = await renderRow([
      program("Now", "20:00", "21:00"),
      program("Next", "21:00", "21:30"),
    ]);

    expect(
      getAllByTestId("program-touchable").map((node) => {
        const { position, left, width } = styleOf(node);
        return { position, left, width };
      }),
    ).toEqual([
      { position: "absolute", left: 0, width: HOUR },
      { position: "absolute", left: HOUR, width: HOUR / 2 },
    ]);
  });

  describe("a program on now", () => {
    beforeEach(() => {
      jest.useFakeTimers({ now: GUIDE_START + 10 * 60 * 1000 });
    });
    afterEach(() => {
      jest.useRealTimers();
    });

    // The guide opened the program's page, whose only use was a Play button:
    // a TV guide starts the channel on the tap.
    test("plays at once, with the touchable on its box", async () => {
      const onPlayLive = jest.fn();
      const { getByTestId, getAllByTestId } = await render(
        <LiveTVGuideRow
          channel={channel}
          programs={[
            program("Now", "20:00", "20:30"),
            program("Later", "20:30", "21:00"),
          ]}
          startTime={GUIDE_START}
          onPlayLive={onPlayLive}
        />,
      );

      const live = getByTestId("program-play");
      expect(styleOf(live)).toMatchObject({
        position: "absolute",
        left: 0,
        width: HOUR / 2,
      });
      // The later program still opens its page.
      expect(getAllByTestId("program-touchable")).toHaveLength(1);

      fireEvent.press(live);
      expect(onPlayLive).toHaveBeenCalledWith(
        expect.objectContaining({ Id: "Now" }),
      );
    });

    test("opens its page when the guide gives no player", async () => {
      const { queryByTestId, getAllByTestId } = await renderRow([
        program("Now", "20:00", "20:30"),
      ]);

      expect(queryByTestId("program-play")).toBeNull();
      expect(getAllByTestId("program-touchable")).toHaveLength(1);
    });
  });

  test("draws nothing for a program over before the first hour", async () => {
    const { root } = await renderRow([
      program("Over", "18:00", "19:30"),
      program("Now", "20:00", "21:00"),
    ]);

    expect(cellsOf(root)).toEqual([{ left: 0, width: HOUR }]);
  });

  test("moves a title along while its program is scrolled past the edge", async () => {
    const { root } = await renderRow(
      [program("Long Movie", "20:00", "21:45")],
      30,
    );

    expect(titleOffsetsOf(root)).toEqual([30]);
  });

  // Following the edge to the program's end, a title had a few points left,
  // wrapped again on every scroll step, then had none.
  test("stops a title short of its program's end, so it keeps its room", async () => {
    const { root } = await renderRow(
      [program("Long Movie", "20:00", "21:45")],
      300,
    );

    expect(titleOffsetsOf(root)).toEqual([
      1.75 * HOUR - LIVE_TV_GUIDE_PINNED_TITLE_MIN_WIDTH,
    ]);
  });

  test("leaves the title of a short program where it is", async () => {
    const { root } = await renderRow([program("News", "20:00", "20:30")], 40);

    expect(titleOffsetsOf(root)).toEqual([0]);
  });

  test("does not move a title before its program reaches the edge", async () => {
    const { root } = await renderRow(
      [program("First", "20:00", "21:00"), program("Second", "21:00", "23:00")],
      40,
    );

    expect(titleOffsetsOf(root)).toEqual([40, 0]);
  });
});
