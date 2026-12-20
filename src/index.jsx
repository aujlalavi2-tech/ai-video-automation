import React from 'react';
import {
  AbsoluteFill,
  Composition,
  Easing,
  interpolate,
  registerRoot,
  spring,
  useCurrentFrame,
  useVideoConfig,
} from 'remotion';
import {loadFont} from '@remotion/google-fonts/NotoSansDevanagari';

// Loads the Hindi (Devanagari) font. Remotion waits for it before rendering.
const {fontFamily} = loadFont('normal', {
  weights: ['400', '700'],
  subsets: ['devanagari', 'latin'],
});

const COLORS = {
  ink: '#14123A',
  marigold: '#F2A900',
  vermilion: '#E4572E',
  paper: '#FFF4DC',
};

// A rising sun disk behind the text.
const Sun = () => {
  const frame = useCurrentFrame();
  const {width, height} = useVideoConfig();
  const y = interpolate(frame, [0, 60], [height * 1.25, height * 0.62], {
    easing: Easing.out(Easing.cubic),
    extrapolateRight: 'clamp',
  });
  return (
    <div
      style={{
        position: 'absolute',
        left: width / 2 - 420,
        top: y - 420,
        width: 840,
        height: 840,
        borderRadius: '50%',
        background: COLORS.vermilion,
        opacity: 0.9,
      }}
    />
  );
};

// A ring of dots that slowly turns around the centre of the screen.
const DotRing = () => {
  const frame = useCurrentFrame();
  const {width, height} = useVideoConfig();
  const count = 28;
  const dots = [];
  for (let i = 0; i < count; i++) {
    const angle = (i / count) * Math.PI * 2 + frame * 0.012;
    const radius = 470;
    const pulse = 1 + 0.35 * Math.sin(frame / 8 + i);
    const size = 16 * pulse;
    dots.push(
      <div
        key={i}
        style={{
          position: 'absolute',
          left: width / 2 + Math.cos(angle) * radius * 1.45 - size / 2,
          top: height / 2 + Math.sin(angle) * radius * 0.78 - size / 2,
          width: size,
          height: size,
          borderRadius: '50%',
          background: COLORS.marigold,
        }}
      />
    );
  }
  return <>{dots}</>;
};

const HelloVideo = ({title, subtitle, note}) => {
  const frame = useCurrentFrame();
  const {fps, durationInFrames} = useVideoConfig();

  // Split by spaces only, so Hindi letter combinations are never broken.
  const words = title.split(' ').filter((w) => w.length > 0);

  // Slow push-in camera move.
  const zoom = interpolate(frame, [0, durationInFrames], [1, 1.07]);

  // Line that draws under the title, like the Devanagari top line.
  const lineWidth = interpolate(frame, [30, 70], [0, 900], {
    easing: Easing.out(Easing.cubic),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const subOpacity = interpolate(frame, [58, 80], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });
  const subShift = interpolate(frame, [58, 80], [40, 0], {
    easing: Easing.out(Easing.cubic),
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const noteOpacity = interpolate(frame, [95, 115], [0, 1], {
    extrapolateLeft: 'clamp',
    extrapolateRight: 'clamp',
  });

  const progress = interpolate(frame, [0, durationInFrames], [0, 100]);

  const fadeToBlack = interpolate(
    frame,
    [durationInFrames - 15, durationInFrames],
    [0, 1],
    {extrapolateLeft: 'clamp'}
  );

  return (
    <AbsoluteFill style={{backgroundColor: COLORS.ink, fontFamily}}>
      <AbsoluteFill style={{transform: `scale(${zoom})`}}>
        <Sun />
        <DotRing />

        <AbsoluteFill
          style={{
            justifyContent: 'center',
            alignItems: 'center',
            flexDirection: 'column',
          }}
        >
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              justifyContent: 'center',
              gap: 56,
            }}
          >
            {words.map((word, i) => {
              const s = spring({
                frame: frame - i * 9,
                fps,
                config: {damping: 11, mass: 0.8},
              });
              return (
                <div
                  key={i}
                  style={{
                    fontSize: 200,
                    fontWeight: 700,
                    color: COLORS.paper,
                    lineHeight: 1.25,
                    opacity: Math.min(1, s * 1.5),
                    transform: `translateY(${(1 - s) * 120}px) scale(${0.7 + 0.3 * s})`,
                  }}
                >
                  {word}
                </div>
              );
            })}
          </div>

          <div
            style={{
              width: lineWidth,
              height: 12,
              borderRadius: 6,
              background: COLORS.marigold,
              marginTop: 10,
            }}
          />

          <div
            style={{
              marginTop: 50,
              fontSize: 76,
              fontWeight: 400,
              color: COLORS.paper,
              opacity: subOpacity,
              transform: `translateY(${subShift}px)`,
            }}
          >
            {subtitle}
          </div>
        </AbsoluteFill>
      </AbsoluteFill>

      <div
        style={{
          position: 'absolute',
          left: 70,
          bottom: 70,
          fontSize: 44,
          color: COLORS.marigold,
          opacity: noteOpacity,
        }}
      >
        {note}
      </div>

      <div
        style={{
          position: 'absolute',
          left: 0,
          bottom: 0,
          height: 14,
          width: `${progress}%`,
          background: COLORS.marigold,
        }}
      />

      <AbsoluteFill
        style={{backgroundColor: '#000', opacity: fadeToBlack}}
      />
    </AbsoluteFill>
  );
};

const Root = () => {
  return (
    <Composition
      id="HelloHindi"
      component={HelloVideo}
      durationInFrames={150}
      fps={30}
      width={1920}
      height={1080}
      defaultProps={{
        title: 'नमस्ते दुनिया',
        subtitle: 'यह मेरा पहला AI वीडियो है',
        note: 'चरण 1: टेस्ट वीडियो',
      }}
    />
  );
};

registerRoot(Root);
