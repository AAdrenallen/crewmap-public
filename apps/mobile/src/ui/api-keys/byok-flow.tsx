import React, { useState } from 'react';
import { View, Text, TextInput, Button, Alert, StyleSheet } from 'react-native';
import { ApiKeys } from '../../core/apiKeys';

/**
 * Component for managing BYOK (Bring-Your-Own Key) API keys
 */
export const ByokFlow = () => {
  const [mapboxToken, setMapboxToken] = useState('');
  const [wazePaidKey, setWazePaidKey] = useState('');
  const [ocmKey, setOcmKey] = useState('');
  const [isSaving, setIsSaving] = useState(false);

  const handleSave = async () => {
    try {
      setIsSaving(true);
      
      // Save Mapbox token if provided
      if (mapboxToken.trim()) {
        const isValid = await ApiKeys.validateMapboxToken(mapboxToken.trim());
        if (!isValid) {
          Alert.alert('Invalid Token', 'The provided Mapbox token is not valid');
          return;
        }
        await ApiKeys.setMapboxToken(mapboxToken.trim());
      }

      // Save Waze paid key if provided
      if (wazePaidKey.trim()) {
        const isValid = await ApiKeys.validateWazePaidKey(wazePaidKey.trim());
        if (!isValid) {
          Alert.alert('Invalid Key', 'The provided Waze paid key is not valid');
          return;
        }
        await ApiKeys.setWazePaidKey(wazePaidKey.trim());
      }

      // Save OCM key if provided
      if (ocmKey.trim()) {
        const isValid = await ApiKeys.validateOcmKey(ocmKey.trim());
        if (!isValid) {
          Alert.alert('Invalid Key', 'The provided OCM key is not valid');
          return;
        }
        await ApiKeys.setOcmKey(ocmKey.trim());
      }

      Alert.alert('Success', 'API keys saved successfully!');
      setMapboxToken('');
      setWazePaidKey('');
      setOcmKey('');
    } catch (error) {
      Alert.alert('Error', 'Failed to save API keys');
      console.error('Error saving API keys:', error);
    } finally {
      setIsSaving(false);
    }
  };

  return (
    <View style={styles.container}>
      <Text style={styles.title}>Bring Your Own API Keys</Text>
      
      <Text style={styles.label}>Mapbox Public Token (pk.xxxxx)</Text>
      <TextInput
        style={styles.input}
        value={mapboxToken}
        onChangeText={setMapboxToken}
        placeholder="Enter your Mapbox token"
        secureTextEntry={false}
      />

      <Text style={styles.label}>Waze Paid API Key</Text>
      <TextInput
        style={styles.input}
        value={wazePaidKey}
        onChangeText={setWazePaidKey}
        placeholder="Enter your Waze paid key"
        secureTextEntry={true}
      />

      <Text style={styles.label}>Open Charge Map API Key</Text>
      <TextInput
        style={styles.input}
        value={ocmKey}
        onChangeText={setOcmKey}
        placeholder="Enter your OCM key"
        secureTextEntry={true}
      />

      <Button 
        title={isSaving ? "Saving..." : "Save Keys"} 
        onPress={handleSave} 
        disabled={isSaving}
      />
    </View>
  );
};

const styles = StyleSheet.create({
  container: {
    padding: 16,
  },
  title: {
    fontSize: 20,
    fontWeight: 'bold',
    marginBottom: 16,
  },
  label: {
    fontSize: 16,
    marginBottom: 8,
  },
  input: {
    borderWidth: 1,
    borderColor: '#ccc',
    borderRadius: 4,
    padding: 8,
    marginBottom: 16,
  },
});
