import React, { useEffect, useLayoutEffect, useMemo } from 'react';
import { createPortal, useFrame, useThree } from '@react-three/fiber';
import { ThreeCanvas } from '@remotion/three';
import { ACESFilmicToneMapping, Color, Object3D, PerspectiveCamera, Scene } from 'three';
import { foodProfile, type Emotion, type FoodProfile, type IngredientProp, type RecipeInput } from '@mat-lab/recipe-core';
import type { GogglePose } from '../hostCues.ts';
import { Chef3D } from './Chef3D.tsx';
import { CookingFood, Flame, IngredientModel, PlatedFood, Steam } from './Food3D.tsx';
import { BURNER, CHEF_POS, PLATE, chefFacing, handPlate, propPositions, type Vec3 } from './layout.ts';
import { PLACE_HAS_STOVE, type DayTime, type Place, type TableDress } from './places.ts';
import { PlaceSet } from './Sets.tsx';
import type { ChefAction, Mood, Shot } from './shots.ts';
import type { MouthShape } from '../visemes.ts';

/** 3D 장면에 넣을 음식 */
export function foodFor(recipe: RecipeInput, photoColor?: string): FoodProfile {
  const food = foodProfile(recipe);
  // 완성 사진이 있으면 사진의 대표 색을 익은 색으로 쓴다
  return photoColor ? { ...food, cookedColor: photoColor } : food;
}

/** 한 프레임의 3D 장면 상태 */
export interface StageState {
  camera: { pos: Vec3; target: Vec3; fov: number };
  emotion: Emotion;
  talking: boolean;
  /** 입 벌림 (0~1, 실제 목소리 크기). 없으면 talking일 때 일정한 파형으로 움직인다 */
  mouth?: number;
  /** 입 모양 종류 (아·이·우·오·에·닫힘, visemes.ts). 없으면 둥근 입 */
  mouthShape?: MouthShape;
  action: ChefAction;
  face: Shot['face'];
  burnerOn: boolean;
  showFoodInVessel: boolean;
  cook: number;
  flip: number;
  plated: Shot['plated'];
  /** 접시 자리 (손에 들지 않을 때). 없으면 PLATE. 실패 접시는 맛조수 옆 조리대(FAIL_PLATE) */
  plateAt?: Vec3;
  /** 재료 소품별 등장 정도 (0~1) */
  propPop: number[];
  chefPop: number;
  /** 고글 동작 자세 (영상마다 한 번, 첫 노트 카드 장면. hostCues.ts). 없으면 평소 모습 */
  goggles?: GogglePose;
  mood: Mood;
  /** 장면이 펼쳐지는 곳 (3D 무대) */
  place: Place;
  /** 영상 한 편의 시간대 조명 */
  dayTime: DayTime;
  /** 식탁 차림 (영상마다) */
  table?: TableDress;
}

/** 분위기별 조명: 은은한 바탕빛 + 창문 쪽 주광 + 피사체 뒤쪽의 색 테두리 조명 */
export const MOODS: Record<Mood, { bg: string; sky: string; ground: string; hemi: number; key: string; keyI: number; rim: string; rimI: number; fire: number }> = {
  morning: { bg: '#F4E2C6', sky: '#FFF4E4', ground: '#A9703F', hemi: 0.8, key: '#FFF0D6', keyI: 2.3, rim: '#8EC2FF', rimI: 1.6, fire: 0 },
  curious: { bg: '#D9D3C7', sky: '#E6F0F0', ground: '#6E5A48', hemi: 0.5, key: '#FFF2E2', keyI: 1.8, rim: '#2FD8C8', rimI: 3.4, fire: 0 },
  // 실패 장면: 살짝 어둡고 차분하게만 (예전 값은 빨강·파랑이 너무 세서 음식이 회색으로 보이고 렌더 오류처럼 보였다)
  gloom: { bg: '#B4ADA6', sky: '#DCE1EA', ground: '#5A4A40', hemi: 0.62, key: '#E2E6EE', keyI: 1.7, rim: '#A9B4CC', rimI: 1.3, fire: 0 },
  fire: { bg: '#E6D0B2', sky: '#FFF0DC', ground: '#8E5A34', hemi: 0.55, key: '#FFE5C2', keyI: 1.8, rim: '#FF7A2E', rimI: 2.6, fire: 1 },
  fresh: { bg: '#F2E9DB', sky: '#FFFFFF', ground: '#9C7A55', hemi: 0.85, key: '#FFFFFF', keyI: 2.3, rim: '#86E3BC', rimI: 1.7, fire: 0 },
  golden: { bg: '#F0D3A8', sky: '#FFE9C4', ground: '#9A6234', hemi: 0.7, key: '#FFD08A', keyI: 2.5, rim: '#FFA53A', rimI: 2.4, fire: 0 },
};

/**
 * 시간대별로 분위기 조명 위에 살짝 얹는 빛: 아침은 맑고 푸르스름하게, 오후는 그대로, 저녁은 낮고 주황빛으로.
 * 장면 분위기(MOODS)가 먼저이고 시간대는 영상끼리 덜 똑같아 보이게 하는 정도로만 섞는다.
 */
export const DAY_LIGHT: Record<DayTime, { keyPos: Vec3; tint: string; amount: number; keyMul: number; hemiMul: number }> = {
  morning: { keyPos: [-3.4, 3.7, 3.0], tint: '#E6F0FF', amount: 0.22, keyMul: 1.02, hemiMul: 1.05 },
  afternoon: { keyPos: [-3.2, 4.2, 2.6], tint: '#FFFFFF', amount: 0, keyMul: 1, hemiMul: 1 },
  evening: { keyPos: [-3.8, 2.5, 2.0], tint: '#FFAE6B', amount: 0.32, keyMul: 0.95, hemiMul: 0.88 },
};

const tinted = (color: string, tint: string, amount: number) => (amount > 0 ? `#${new Color(color).lerp(new Color(tint), amount).getHexString()}` : color);

const MoodLights: React.FC<{ mood: Mood; dayTime: DayTime; camera: StageState['camera'] }> = ({ mood, dayTime, camera }) => {
  const d = DAY_LIGHT[dayTime];
  const base = MOODS[mood];
  const m = {
    ...base,
    bg: tinted(base.bg, d.tint, d.amount * 0.6),
    sky: tinted(base.sky, d.tint, d.amount),
    key: tinted(base.key, d.tint, d.amount * 1.3),
    keyI: base.keyI * d.keyMul,
    hemi: base.hemi * d.hemiMul,
  };
  const rimTarget = useMemo(() => new Object3D(), []);
  // 카메라 반대편 위쪽에서 피사체를 비추는 테두리 조명
  const [px, py, pz] = camera.pos;
  const [tx, ty, tz] = camera.target;
  const dx = tx - px;
  const dz = tz - pz;
  const len = Math.hypot(dx, dz) || 1;
  const rimPos: Vec3 = [tx + (dx / len) * 2.2 - (dz / len) * 1.2, ty + 1.8, tz + (dz / len) * 2.2 + (dx / len) * 1.2];
  rimTarget.position.set(tx, ty, tz);
  rimTarget.updateMatrixWorld();
  return (
    <>
      <color attach="background" args={[m.bg]} />
      <hemisphereLight args={[m.sky, m.ground, m.hemi]} />
      <ambientLight intensity={0.15} />
      <directionalLight
        position={d.keyPos}
        intensity={m.keyI}
        color={m.key}
        castShadow
        shadow-mapSize={[1024, 1024]}
        shadow-camera-left={-3}
        shadow-camera-right={3}
        shadow-camera-top={3}
        shadow-camera-bottom={-3}
        shadow-bias={-0.0008}
      />
      <primitive object={rimTarget} />
      <directionalLight position={rimPos} target={rimTarget} intensity={m.rimI} color={m.rim} />
      {/* 불빛: 예전(1.6, 팬 바로 위)은 팬 속 음식이 하얗게 날아갔다. 조금 약하게, 팬 앞쪽 비스듬히에서 */}
      {m.fire > 0 && <pointLight position={[BURNER[0] + 0.15, BURNER[1] + 0.5, BURNER[2] + 0.45]} color="#FF8A3D" intensity={0.9 * m.fire} distance={2.2} decay={1.5} />}
    </>
  );
};

const CameraRig: React.FC<{ pos: Vec3; target: Vec3; fov: number }> = ({ pos, target, fov }) => {
  const camera = useThree((s) => s.camera) as PerspectiveCamera;
  useLayoutEffect(() => {
    camera.position.set(...pos);
    camera.fov = fov;
    camera.near = 0.05;
    camera.far = 30;
    camera.lookAt(...target);
    camera.updateProjectionMatrix();
  }, [camera, pos, target, fov]);
  return null;
};

/**
 * 렌더러 설정. 색 처리(톤 매핑)는 기본 ACES 그대로 둔다: 제품 색을 지키는 Khronos PBR Neutral도 시험했지만(2026-11)
 * 무대·식탁보까지 한꺼번에 주황빛으로 짙어져 인공적으로 보였다(채도가 지나치면 인공적으로 보인다는 연구와 같은 방향).
 * 음식·그릇·재료 소품(만화풍 재질, toon.ts)은 ACES를 쓰지 않고 재질 안에서 빛을 정리한다:
 * ACES는 여러 조명이 겹친 팬 속 주황 음식을 노랑·흰색으로 틀어 전구처럼 빛나게 했다.
 */
const GL = { antialias: true, preserveDrawingBuffer: true, toneMapping: ACESFilmicToneMapping };

/** 한 상태의 3D 장면 내용 (조명·주방·음식·소품·맛조수) */
const SceneContents: React.FC<{ frame: number; state: StageState; food: FoodProfile; props: IngredientProp[] }> = ({ frame, state, food, props }) => {
  const facing = chefFacing(state);
  const positions = propPositions(props.length);
  return (
    <>
      <MoodLights mood={state.mood} dayTime={state.dayTime} camera={state.camera} />
      <PlaceSet place={state.place} dayTime={state.dayTime} table={state.table} />
      {/* 팬·불은 불이 있는 무대(주방·연구실)에만 */}
      {PLACE_HAS_STOVE[state.place] && (
        <>
          <Flame frame={frame} on={state.burnerOn} />
          <CookingFood food={food} cook={state.cook} frame={frame} stirring={state.action === 'cook'} flip={state.flip} showFood={state.showFoodInVessel} />
          {state.showFoodInVessel && state.burnerOn && <Steam origin={[BURNER[0], BURNER[1] + 0.12, BURNER[2]]} frame={frame} amount={3} />}
        </>
      )}
      {state.action === 'present' ? (
        <PlatedFood food={state.plated === 'none' ? null : food} failed={state.plated === 'failed'} frame={frame} origin={handPlate(facing)} />
      ) : (
        <PlatedFood food={state.plated === 'none' ? null : food} failed={state.plated === 'failed'} frame={frame} origin={state.plateAt ?? PLATE} />
      )}
      {props.map((p, i) => (
        <IngredientModel key={i} prop={p} position={positions[i]!} pop={state.propPop[i] ?? 0} />
      ))}
      <Chef3D emotion={state.emotion} frame={frame} talking={state.talking} mouth={state.mouth} mouthShape={state.mouthShape} action={state.action} facing={facing} position={CHEF_POS} pop={state.chefPop} goggles={state.goggles} />
    </>
  );
};

/**
 * 비교 장면: 같은 캔버스의 위쪽 절반에 다른 상태(건너뛴 쪽)를, 아래쪽 절반에 기본 장면을 그린다.
 * 캔버스(WebGL)를 하나 더 만들지 않는다 — 휴대폰 사파리는 캔버스가 여럿이거나 자주 새로 만들어지면 멈춘다.
 */
const SplitTop: React.FC<{ frame: number; state: StageState; food: FoodProfile }> = ({ frame, state, food }) => {
  const scene = useMemo(() => new Scene(), []);
  const cam = useMemo(() => new PerspectiveCamera(), []);
  const main = useThree((s) => s.camera) as PerspectiveCamera;
  const size = useThree((s) => s.size);
  const { pos, target, fov } = state.camera;
  useLayoutEffect(() => {
    cam.position.set(...pos);
    cam.fov = fov;
    cam.near = 0.05;
    cam.far = 30;
    cam.lookAt(...target);
  }, [cam, pos, target, fov]);
  // 비교 장면이 끝나면 기본 카메라 화면비를 캔버스 전체로 되돌린다
  useEffect(
    () => () => {
      main.aspect = size.width / size.height;
      main.updateProjectionMatrix();
    },
    [main, size],
  );
  // 우선순위 1: R3F 기본 그리기 대신 위·아래를 나눠 그린다
  useFrame(({ gl, scene: mainScene, camera, size }) => {
    const top = Math.round(size.height / 2);
    const draw = (s: Scene, c: PerspectiveCamera, y: number, h: number) => {
      gl.setViewport(0, y, size.width, h);
      gl.setScissor(0, y, size.width, h);
      c.aspect = size.width / h;
      c.updateProjectionMatrix();
      gl.render(s, c);
    };
    gl.setScissorTest(true);
    draw(scene, cam, size.height - top, top);
    draw(mainScene, camera as PerspectiveCamera, 0, size.height - top);
    gl.setScissorTest(false);
    gl.setViewport(0, 0, size.width, size.height);
  }, 1);
  return createPortal(<SceneContents frame={frame} state={state} food={food} props={[]} />, scene);
};

/** 우선순위 1인 빈 그리기: R3F 기본 그리기(gl.render)를 건너뛴다 (SplitTop과 같은 방법) */
const SkipDraw: React.FC = () => {
  useFrame(() => {}, 1);
  return null;
};

export const KitchenScene: React.FC<{
  width: number;
  height: number;
  frame: number;
  state: StageState;
  food: FoodProfile;
  props: IngredientProp[];
  /** 비교 장면: 위쪽 절반에 그릴 상태 (같은 캔버스 안에 그린다) */
  split?: StageState | null;
  /** 이 프레임은 그리지 않는다 (농담 그림이 화면을 덮는 동안). 캔버스는 그대로 두어 다시 만들지 않는다 */
  skip?: boolean;
}> = ({ width, height, frame, state, food, props, split, skip }) => (
  // dpr 1: 영상은 1080×1920 그대로 그린다. 휴대폰(화면 배율 3)에서 3배 크기로 그리면 메모리가 넘쳐 브라우저가 멈춘다
  <ThreeCanvas width={width} height={height} dpr={1} shadows gl={GL} camera={{ fov: state.camera.fov, position: state.camera.pos }}>
    <CameraRig {...state.camera} />
    <SceneContents frame={frame} state={state} food={food} props={props} />
    {split && !skip && <SplitTop frame={frame} state={split} food={food} />}
    {skip && <SkipDraw />}
  </ThreeCanvas>
);
