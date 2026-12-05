export type DeviceMode = 'phone' | 'computer';

export interface DeviceModeConfig {
  id: DeviceMode;
  label: string;
  useMotionSensors: boolean;
  allowKeyboardTilt: boolean;
  rotateGlassVisual: boolean;
  hint: string;
}

export const DEVICE_MODE_CONFIGS: Record<DeviceMode, DeviceModeConfig> = {
  phone: {
    id: 'phone',
    label: 'Telemóvel',
    useMotionSensors: true,
    allowKeyboardTilt: false,
    rotateGlassVisual: false,
    hint: 'Incline o telemóvel para trás ou para o lado para beber',
  },
  computer: {
    id: 'computer',
    label: 'Computador',
    useMotionSensors: false,
    allowKeyboardTilt: true,
    rotateGlassVisual: true,
    hint: 'Arraste o copo com o rato ou mantenha Beber premido',
  },
};

export type SensorStatus = 'idle' | 'active' | 'denied' | 'unsupported';
