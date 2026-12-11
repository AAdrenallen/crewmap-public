import { useEffect, useState } from 'react';
import {
  Alert,
  StyleSheet,
  Text,
  View,
} from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import Animated, { FadeIn, FadeOut, ZoomIn, useAnimatedStyle, useSharedValue, withTiming } from 'react-native-reanimated';
import { t } from '@crewmap/shared/i18n';
import { engine } from '../../core/engine';
import { useApp } from '../../core/store';
import { Button, Card, Chip, Field, Icon, IconButton, SwitchRow } from '../../ui/kit';
import { palette, radius, space, type, useTheme } from '../../ui/theme';

interface Feature {
  id: string;
  name: string;
  description: string;
  defaultOn: boolean;
  batteryImpact: string;
  icon: string;
}

export function FunFeaturesModal({ onContinue }: { onContinue: () => void }) {
  const insets = useSafeAreaInsets();
  const th = useTheme();
  const [features, setFeatures] = useState<Feature[]>([]);
  const [selectedPreset, setSelectedPreset] = useState<'balanced' | 'fun' | 'saver'>('balanced');
  const [totalBatteryImpact, setTotalBatteryImpact] = useState<string>('');
  const [showModal, setShowModal] = useState(true);
  
  // Feature definitions with battery impact estimates
  useEffect(() => {
    const featureList: Feature[] = [
      {
        id: 'local3d',
        name: t('onb.funFeatures.local3d'),
        description: t('onb.funFeatures.local3dDesc'),
        defaultOn: true,
        batteryImpact: '+1.5%/hr',
        icon: 'map'
      },
      {
        id: 'glareProof',
        name: t('onb.funFeatures.glareProof'),
        description: t('onb.funFeatures.glareProofDesc'),
        defaultOn: true,
        batteryImpact: '~0.2%/hr',
        icon: 'sun'
      },
      {
        id: 'voiceCoPilot',
        name: t('onb.funFeatures.voiceCoPilot'),
        description: t('onb.funFeatures.voiceCoPilotDesc'),
        defaultOn: true,
        batteryImpact: '+0.2%/hr',
        icon: 'volume'
      },
      {
        id: 'crewColorTints',
        name: t('onb.funFeatures.crewColorTints'),
        description: t('onb.funFeatures.crewColorTintsDesc'),
        defaultOn: true,
        batteryImpact: '~0.1%/hr',
        icon: 'users'
      },
      {
        id: 'hybridVoice',
        name: t('onb.funFeatures.hybridVoice'),
        description: t('onb.funFeatures.hybridVoiceDesc'),
        defaultOn: false,
        batteryImpact: '+0.2%/hr',
        icon: 'volume'
      },
      {
        id: 'eventDriftAI',
        name: t('onb.funFeatures.eventDriftAI'),
        description: t('onb.funFeatures.eventDriftAI'),
        defaultOn: false,
        batteryImpact: '+0.3%/hr',
        icon: 'brain'
      },
      {
        id: 'offlineRoutePrefetch',
        name: t('onb.funFeatures.offlineRoutePrefetch'),
        description: t('onb.funFeatures.offlineRoutePrefetchDesc'),
        defaultOn: false,
        batteryImpact: '+1.0%/hr',
        icon: 'download'
      },
      {
        id: 'dashcamAI',
        name: t('onb.funFeatures.dashcamAI'),
        description: t('onb.funFeatures.dashcamAIDesc'),
        defaultOn: false,
        batteryImpact: '8–14%/hr — charging recommended',
        icon: 'camera'
      }
    ];
    
    setFeatures(featureList);
  }, []);
  
  // Calculate total battery impact based on selected features
  useEffect(() => {
    let total = 0;
    const enabledFeatures = features.filter(f => f.defaultOn);
    
    enabledFeatures.forEach(feature => {
      if (feature.batteryImpact.includes('/hr')) {
        const impact = parseFloat(feature.batteryImpact);
        if (!isNaN(impact)) {
          total += impact;
        }
      }
    });
    
    setTotalBatteryImpact(`~${total.toFixed(1)}%/hr`);
  }, [features]);
  
  // Apply preset configurations
  const applyPreset = (preset: 'balanced' | 'fun' | 'saver') => {
    setSelectedPreset(preset);
    
    const updatedFeatures = features.map(feature => {
      switch (preset) {
        case 'balanced':
          return { ...feature, defaultOn: feature.id === 'local3d' || feature.id === 'glareProof' || feature.id === 'voiceCoPilot' || feature.id === 'crewColorTints' };
        case 'fun':
          return { ...feature, defaultOn: true };
        case 'saver':
          return { ...feature, defaultOn: false };
        default:
          return feature;
      }
    });
    
    setFeatures(updatedFeatures);
  };
  
  // Toggle individual feature
  const toggleFeature = (id: string) => {
    const updatedFeatures = features.map(feature => 
      feature.id === id ? { ...feature, defaultOn: !feature.defaultOn } : feature
    );
    setFeatures(updatedFeatures);
  };
  
  // Save settings and continue
  const saveSettingsAndContinue = async () => {
    try {
      const featureSettings: Record<string, boolean> = {};
      
      features.forEach(feature => {
        featureSettings[feature.id] = feature.defaultOn;
      });
      
      // Save to engine
      await engine.saveSettings({
        // These will be saved in the new settings system
      });
      
      setShowModal(false);
      onContinue();
    } catch (error) {
      Alert.alert(t('common.error'), error instanceof Error ? error.message : String(error));
    }
  };
  
  const animatedStyle = useAnimatedStyle(() => ({
    opacity: withTiming(showModal ? 1 : 0, { duration: 200 })
  }));
  
  if (!showModal) {
    return null;
  }
  
  return (
    <Animated.View 
      style={[styles.modalOverlay, animatedStyle]}
      entering={FadeIn}
      exiting={FadeOut}
    >
      <View style={[styles.modalContainer, { paddingBottom: insets.bottom + space(6) }]}>
        <View style={styles.header}>
          <IconButton 
            icon="close" 
            label={t('common.close')} 
            onPress={() => setShowModal(false)} 
            style={{ position: 'absolute', right: space(2), top: space(2) }}
          />
          <Text style={[type.title, { color: th.text, textAlign: 'center' }]}>
            {t('onb.funFeatures.title')}
          </Text>
        </View>
        
        <Text style={[type.body, { color: th.textSoft, textAlign: 'center', marginBottom: space(6) }]}>
          {t('onb.funFeatures.subtitle')}
        </Text>
        
        {/* Preset Buttons */}
        <View style={styles.presetsContainer}>
          <Chip 
            label={t('onb.funFeatures.presetBalanced')} 
            active={selectedPreset === 'balanced'} 
            onPress={() => applyPreset('balanced')}
            size="small"
          />
          <Chip 
            label={t('onb.funFeatures.presetFun')} 
            active={selectedPreset === 'fun'} 
            onPress={() => applyPreset('fun')}
            size="small"
          />
          <Chip 
            label={t('onb.funFeatures.presetSaver')} 
            active={selectedPreset === 'saver'} 
            onPress={() => applyPreset('saver')}
            size="small"
          />
        </View>
        
        {/* Battery Impact Display */}
        <Card style={[styles.batteryCard, { backgroundColor: th.card }]}>
          <Text style={[type.body, { color: th.text }]}>
            {t('onb.funFeatures.totalBattery', { impact: totalBatteryImpact })}
          </Text>
        </Card>
        
        {/* Features List */}
        <View style={styles.featuresContainer}>
          {features.map((feature) => (
            <SwitchRow
              key={feature.id}
              icon={feature.icon as any}
              label={feature.name}
              value={feature.defaultOn}
              onChange={() => toggleFeature(feature.id)}
              hint={feature.batteryImpact}
              style={{ marginBottom: space(2) }}
            />
          ))}
        </View>
        
        <Button 
          label={t('onb.funFeatures.continue')} 
          onPress={saveSettingsAndContinue} 
          style={{ marginTop: space(4) }}
        />
      </View>
    </Animated.View>
  );
}

const styles = StyleSheet.create({
  modalOverlay: {
    position: 'absolute',
    top: 0,
    left: 0,
    right: 0,
    bottom: 0,
    backgroundColor: 'rgba(0, 0, 0, 0.5)',
    zIndex: 1000,
    justifyContent: 'center',
    alignItems: 'center',
  },
  modalContainer: {
    width: '90%',
    maxWidth: 500,
    borderRadius: radius.xl,
    backgroundColor: palette.background,
    padding: space(4),
    maxHeight: '80%',
  },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'center',
    marginBottom: space(4),
  },
  presetsContainer: {
    flexDirection: 'row',
    justifyContent: 'space-around',
    marginBottom: space(4),
  },
  batteryCard: {
    padding: space(3),
    borderRadius: radius.m,
    marginBottom: space(4),
  },
  featuresContainer: {
    maxHeight: 300,
    overflow: 'scroll',
  },
});